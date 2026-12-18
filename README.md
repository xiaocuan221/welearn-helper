# Welearn 助手

Welearn 助手是面向 WE Learn 的 Microsoft Edge 扩展。安装后，课程页会显示助手面板，可查看章节目录和平台用时，使用定时切节和连续答题功能。

## 安装

1. 从仓库的 **Releases** 下载 `Welearn助手-Edge-2.12.3.zip` 并解压。
2. 在 Edge 打开 `edge://extensions`，开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择含有 `manifest.json` 的文件夹。
4. 打开或刷新 WE Learn 课程页。若之前通过脚本猫安装过 Welearn 助手，请先停用旧脚本。

从本仓库下载源码时，可以直接加载 `Welearn助手-Edge` 文件夹。

## 使用

- **章节与用时**　在「定时挂机」设置中展开章节、选择小节并查看平台用时。切换小节时自动同步。
- **定时挂机**　按设置的时间切换小节。计时单位可选秒或分钟，也可按平台累计用时设置跳过阈值。
- **连续答题**　可独立控制自动提交与答题后翻页。遇到提交按钮暂时不可用的情况，会等待并提示处理。
- **外观**　面板支持浅色、深色和跟随系统，可切换主题色。作者为[小川](https://github.com/xiaocuan221)。

## 从源码构建

`Welearn助手.user.js` 是功能源码，`Welearn助手-Edge/` 是可以直接加载的 Manifest V3 扩展。修改源码后，在仓库根目录执行以下命令，需要 Python 3.9 或更新版本。

```bash
python build_edge_extension.py
```

构建会更新扩展目录，并按源码版本生成 `Welearn助手-Edge-<版本>.zip`。这个 ZIP 可作为 GitHub Release 的安装附件。
