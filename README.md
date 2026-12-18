# Welearn 助手

Welearn 助手是面向 WE Learn 的独立 Microsoft Edge 扩展，无需安装脚本猫。在课程页打开助手面板，即可查看章节和学习用时，使用定时切节或连续答题。

**[下载 Edge 安装包 · v2.12.3](https://github.com/xiaocuan221/welearn-helper/releases/download/v2.12.3/Welearn-Helper-Edge-2.12.3.zip)** · [查看最新 Release](https://github.com/xiaocuan221/welearn-helper/releases/latest)

## 插件功能

| 功能 | 用法 |
| --- | --- |
| 章节与学习用时 | 展开章节，查看每个小节的平台用时。切换小节时自动同步。 |
| 定时挂机 | 选中要计时的小节，设置每节时长和随机浮动。两项都支持秒或分钟，可按平台累计用时跳过已达标的小节。 |
| 连续答题 | 单独控制自动提交与答题后翻页，自动跳过录音题。提交按钮暂时不可用时会等待，超时后提示手动处理。 |
| 防卡死与恢复 | 可设置识别超时、翻页超时和重试次数。遇到连续异常时暂停，可查看运行日志，也可启用刷新后断点续跑。 |
| 面板外观 | 磨砂玻璃面板支持浅色、深色、跟随系统和多种主题色。 |

## 界面截图

截图来自 v2.12.3 的 Edge 扩展，章节名称和用时使用示例数据。点击图片可查看原图。

| 主面板 | 定时挂机设置 | 章节用时 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/main-panel.png"><img src="docs/screenshots/main-panel.png" width="230" alt="Welearn 助手主面板，显示答题选项和定时挂机入口"></a> | <a href="docs/screenshots/timer-settings.png"><img src="docs/screenshots/timer-settings.png" width="230" alt="每节计时 3 分钟、随机浮动 20 秒、平台用时达到 5 分钟时跳过"></a> | <a href="docs/screenshots/chapter-durations.png"><img src="docs/screenshots/chapter-durations.png" width="230" alt="展开的章节目录，列出章节总用时、小节用时和达标跳过标记"></a> |

## 在 Edge 中安装

1. 下载上方的 Edge 安装包 ZIP 并解压。
2. 在 Edge 地址栏输入 `edge://extensions`，开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择解压后包含 `manifest.json` 的文件夹。
4. 如果脚本猫中还有旧版 Welearn 助手，先停用旧脚本。打开或刷新 WE Learn 课程页，即可看到助手面板。

从仓库下载源码时，也可以在第 3 步直接选择 `Welearn助手-Edge` 文件夹。[Microsoft Edge 官方安装说明](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/getting-started/extension-sideloading)

## 从源码构建

`Welearn助手.user.js` 是功能源码，`Welearn助手-Edge/` 是可以直接加载的 Manifest V3 扩展。修改源码后，在仓库根目录执行以下命令，需要 Python 3.9 或更新版本。

```bash
python build_edge_extension.py
```

构建会更新扩展目录，并按源码版本生成 `Welearn助手-Edge-<版本>.zip`。这个 ZIP 可作为 GitHub Release 的安装附件。

作者 [小川](https://github.com/xiaocuan221)
