# Clash for Windows Chinese<img src="https://github.com/Z-Siqi/Clash-for-Windows_Chinese/blob/main/image/image_clash.png?raw=true" width="30" height="30">

### Clash 优化版

**提供支持切换 Mihomo 核心的 Clash for Windows 前汉化版**

效果图

[![photo](https://github.com/user-attachments/assets/c19f8e32-a3c6-4773-b594-2b4e3a9741a7)](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/)

**支持的clash版本:**

[0.15.3](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/tag/CFW-V0.15.3_CN-V4)
~
[当前的最新兼容](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/latest)

**基本特征&介绍:**

* 彻底逆向原版的混淆代码以允许审计, 贡献, 扩展
* 可选择使用 2023 年的旧 Clash 核心 或 使用支持 AnyTLS 等新协议的 Mihomo 核心 (在设置页面中切换)
* 维护频率会按照最低可用限度进行更新, 在我能力范围内提供不定期维护支持

**<details><summary>下载前你需要知晓的内容:</summary>**

~**The repository was archived (Nov 3, 2023) due to: [README.md](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/blob/main/CFW/README.md)**~

  **下载将代表你对以下内容无任何异议**

**非官方版本，Unofficial！** 

*简单来说，这个库提供的Clash for Windows是修改过的，~请在向原版Clash for Windows反馈漏洞前先更换回原版~(原版已删库, 有问题可尝试在此提交 issue 但不保证修复)*

**修改的方式/内容大致说明列表**

    请查看过往提交历史, 现在提供的 Optimize 版本的代码库改动极大

代理核心支持：

* 默认使用 Mihomo 的 Core，
* 可在“设置 → 通用 → 代理核心”切换为 2023 Clash Core；切换后应用会自动重启代理核心以兼容旧的配置和使用习惯。
* Mihomo 模式支持 AnyTLS。内置配置编辑器可编辑常用 AnyTLS 字段，并在再次编辑时保留 ShadowTLS、ResTLS、JLS 等高级字段。
* 当前构建资源包含 Windows x64、Windows x86、Windows ARM64、Linux x64、Linux ARM64、macOS Intel 和 macOS Apple Silicon 的 Mihomo 核心。

**重要内容**

    ----------------------------------------------------
    * Important, You MUST agree!
    * 此项目不为中国大陆地区提供任何帮助与支持
    * 赞助商的一切内容与该库无关
    * 该库不承担由使用者造成的任何行为带来的责任
    * 该库的所有内容仅存在于GitHub
    ----------------------------------------------------

</details>

*** 
### 讨论/Discussions

**[参与或发起讨论](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/discussions)**

### 参与该项目的开发/工作
*通过提出 Pull Request 将你的维护添加到下一个版本的更新里并成为这个库的共同维护者*

界面使用 Vue 3、Vue Router 4 和 Vuex 4。从仓库根目录运行 `npm ci` 安装开发依赖和构建浏览器资源，再运行 `npm test`。测试需要 Node.js 18 或更高版本，打包需要 Node.js 22.12 或更高版本。贡献说明见 [`AGENTS.md`](AGENTS.md) 和[开发文档](docs/README.md)。

新增组件或页面可参考[功能扩展指南](docs/development/extending-electron.md)。本地启动前请阅读[源码运行指南](docs/development/local-runtime.md)。使用临时数据检查固定场景的命令为 `npm run dev:smoke -- <Electron 路径>`。

**[这些issues非常需要您的帮助/贡献](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/issues?q=label%3A%22Need+Help%22+)**

***

#### 赞助商的广告

[![ads](https://github.com/user-attachments/assets/9fd317b9-33c4-493c-b869-67e1cb6a853c)](https://live.cute-cloud.de/register?code=uIyXpA5O)

[[CUTECLOUD](https://live.cute-cloud.de/register?code=uIyXpA5O)] 多年老牌机场，有试用，线路优秀，解锁全面，并提供丰富的共享账户。速度与稳定性很好，Youtube全天8K无压。
[点击此处或图片直达](https://live.cute-cloud.de/register?code=uIyXpA5O)

***
### 快速导航
[前往汉化下载界面](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases)

[Clash for Windows 线上文档副本](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/wiki)

~[前往原版Clash for Windows下载界面](https://github.com/Fndroid/clash_for_windows_pkg/releases)~

#### 能够解压7z格式的软件

[NanaZip](https://github.com/M2Team/NanaZip) *(兼容Windows11)*

[7-Zip](https://www.7-zip.org/)

[WinRAR](https://www.rarlab.com/)

***

### 如果你喜欢的话，可以考虑[向我赞助](https://github.com/sponsors/Z-Siqi)
