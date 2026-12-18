"""Build the unpacked WE Learn extension and its ZIP from the current userscript."""

import json
import re
from pathlib import Path
from textwrap import dedent
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / 'Welearn助手.user.js'
EXTENSION = ROOT / 'Welearn助手-Edge'

STYLE_BLOCK = re.compile(
    r"^    function installPanelStyle\(\) \{\n"
    r"        const style = document\.createElement\('style'\);\n"
    r"        style\.id = 'welearn-helper-style';\n"
    r"        style\.textContent = " + chr(96) + r"\n(?P<css>.*?)\n        " + chr(96) + r";\n"
    r"        document\.head\.appendChild\(style\);\n"
    r"    \}\n\n",
    re.MULTILINE | re.DOTALL,
)

THEME_STORAGE = """
    const themeKey = 'welearnHelper.theme';

    function readTheme() {
        try {
            return JSON.parse(localStorage.getItem(themeKey));
        } catch {
            return null;
        }
    }

    function saveTheme(theme) {
        try {
            localStorage.setItem(themeKey, JSON.stringify(theme));
        } catch {
            // 存储不可用时，当前页面仍可切换主题。
        }
    }

"""


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'无法定位唯一的脚本片段 {old!r}')
    return text.replace(old, new, 1)


def main():
    header, marker, script = SOURCE.read_text(encoding='utf-8-sig').partition('// ==/UserScript==\n')
    if not marker:
        raise ValueError('缺少用户脚本元数据')
    metadata = dict(re.findall(r'^// @(\w+)\s+(.+)$', header, re.MULTILINE))
    matches = re.findall(r'^// @match\s+(\S+)$', header, re.MULTILINE)
    course_matches = [pattern for pattern in matches if '://welearn.sflep.com/' in pattern]
    frame_matches = [pattern for pattern in matches if pattern.startswith('https://centercourseware.sflep.com/')]
    if not course_matches or not frame_matches or len(course_matches) + len(frame_matches) != len(matches):
        raise ValueError('请检查课程页和课件页的匹配范围')

    style = STYLE_BLOCK.search(script)
    if not style or '${' in style['css']:
        raise ValueError('无法提取静态面板样式')
    css = dedent(style['css']) + '\n'
    script = replace_once(script, style[0], '')
    script = replace_once(script, '        installPanelStyle();\n', '')
    for color, name in [('#8159ed', 'next'), ('#23bc66', 'submit'), ('#ff9208', 'timer')]:
        script = replace_once(script, f'class="wl-symbol" style="--symbol:{color}"',
                              f'class="wl-symbol wl-symbol-{name}"')
        css += f'#welearnHelperPanel .wl-symbol-{name} {{ --symbol: {color}; }}\n'

    script = replace_once(script, '    function configureAppearance(root) {',
                          THEME_STORAGE.lstrip('\n') + '    function configureAppearance(root) {')
    script = replace_once(script, "GM_getValue('welearnTheme', null)", 'readTheme()')
    script = replace_once(script, "GM_setValue('welearnTheme', { mode, color: theme.color })",
                          'saveTheme({ mode, color: theme.color })')
    if re.search(r'\bGM_\w+', script):
        raise ValueError('扩展还依赖用户脚本 API')

    manifest = {
        'manifest_version': 3,
        'name': metadata['name'],
        'version': metadata['version'],
        'description': metadata['description'],
        'author': metadata['author'],
        'homepage_url': metadata['homepageURL'],
        'content_scripts': [
            {
                'matches': course_matches,
                'css': ['panel.css'],
                'js': ['welearn.js'],
                'run_at': 'document_idle',
                'world': 'MAIN',
            },
            {
                'matches': frame_matches,
                'js': ['welearn.js'],
                'all_frames': True,
                'run_at': 'document_idle',
                'world': 'MAIN',
            },
        ],
    }

    files = {
        'manifest.json': (json.dumps(manifest, indent=2, ensure_ascii=False) + '\n').encode('utf-8'),
        'welearn.js': script.encode('utf-8'),
        'panel.css': css.encode('utf-8'),
    }
    EXTENSION.mkdir(exist_ok=True)
    for name, data in files.items():
        (EXTENSION / name).write_bytes(data)
    archive = ROOT / f'Welearn助手-Edge-{manifest["version"]}.zip'
    temp_archive = archive.with_suffix('.zip.tmp')
    with ZipFile(temp_archive, 'w', ZIP_DEFLATED) as bundle:
        for name, data in files.items():
            bundle.writestr(name, data)
    temp_archive.replace(archive)
    print(archive.name)


if __name__ == '__main__':
    main()
