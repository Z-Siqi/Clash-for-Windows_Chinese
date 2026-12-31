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

* 提供可直接阅读、测试和构建的 Electron 源码，欢迎审计和贡献。
* 可选择使用 2023 年的旧 Clash 核心 或 使用支持 AnyTLS 等新协议的 Mihomo 核心 (在设置页面中切换)
* 维护频率会按照最低可用限度进行更新, 在我能力范围内提供不定期维护支持

**<details><summary>下载前你需要知晓的内容:</summary>**

~**The repository was archived (Nov 3, 2023) due to: [README.md](https://github.com/Z-Siqi/Clash-for-Windows_Chinese/blob/main/CFW/README.md)**~

  **下载将代表你对以下内容无任何异议**

**非官方版本，Unofficial！** 

*简单来说，这个库提供的Clash for Windows是修改过的，~请在向原版Clash for Windows反馈漏洞前先更换回原版~(原版已删库, 有问题可尝试在此提交 issue 但不保证修复)*

**修改的方式/内容大致说明列表**

    请查看过往提交历史, 现在提供的 Optimize 版本的代码库改动极大

**键盘操作**

* 按 `1` 到 `9` 按侧栏顺序切页。用 `Tab`、`Shift+Tab` 前后移动焦点，在按钮和菜单项之间也可以用方向键、`Home` 和 `End`。按 `Enter` 或空格触发按钮，按 `Shift+F10` 打开当前项的右键菜单。
* 进入「连接」后按 `Tab` 聚焦搜索框。输入时数字会写入搜索框。按 `↓` 进入筛选，按 `Esc` 返回搜索框，再按 `Esc` 退出输入并保留搜索内容，随后可以用数字切页。
* 在侧栏、配置列表和策略组编辑器中可按 `Alt+↑` 或 `Alt+↓` 排序。在策略组旁选择「添加」可直接添加成员。弹窗中用 `Tab` 循环选择控件，按 `Esc` 关闭可取消的弹窗。

**代理核心与配置兼容**

* 新设置默认使用 Mihomo。可在“设置 → 通用 → 代理核心”选择 2023 年的旧版 Clash。切换时核心会重启，两个核心共用 CFW 数据目录，已有的核心选择会保留。
* 切换前会按目标核心检查启动配置、通用页 TUN 和 YAML Mixin。遇到兼容问题可以先取消切换。JavaScript Mixin 只在实际应用配置时执行，执行后的配置会再次检查。
* 配置编辑器按所选核心显示节点、策略组和规则。Mihomo 支持编辑 VLESS、Trojan、AnyTLS、Hysteria2、TUIC 等节点，以及逻辑规则和命名子规则。删除最后一个手动成员时，来自 `use` 或 `include-all*` 的动态组及其规则会保留。
* 配置编辑器中的「Mihomo 选项」可以修改域名嗅探、Geo 数据源与更新间隔、局域网访问范围、代理提供者、规则提供者和额外监听器。返回配置编辑器后点击「保存」才写入文件。新增监听器默认绑定 `127.0.0.1`，更改地址前请检查访问权限。
* Mihomo 配置中的 `lan-allowed-ips` 与本机允许范围取交集，`lan-disallowed-ips` 追加到本机禁止范围。应用会回读核对这两项，不会因此打开局域网访问或改动混合端口。这些列表不代替额外监听器自身的访问控制。
* 在提供者页可以更新 MRS 规则集并定位文件。MRS 是二进制格式，修改规则内容时请编辑原始 YAML 或文本再重新转换。引用同一缓存的文件提供者会在下载后刷新。内置编辑器保存文本提供者前会检查缓存是否已更新，发生冲突时可复制只读草稿。内联提供者在所属配置中编辑。
* 图形编辑器只改动需要更新的字段及相关引用，保留其他内容的注释、空行和原有格式。为避免改动共享模板影响其他条目，必要时会单独展开受影响的 YAML 别名。保存前会重新解析并核对结果，核对失败时保留原文件和草稿。
* 对旧格式 VMess 节点，Mihomo 在加载和刷新时补齐缺失的 `alterId` 和 `cipher`，保留已有值。文件和 HTTP 提供者也适用。若加载后提供者没有可用节点，请检查过滤条件和节点格式。
* 编辑期间如果订阅更新或其他编辑器改写了同一部分，保存会停止。文本编辑器会提供只读草稿供复制，图形编辑器会保留当前编辑内容。单独修改子规则时，编辑器会合入最新的主规则。
* 节点改名会同步更新 DNS 地址中的策略选择和 Tailscale、EasyTier 节点引用。删除 DNS 正在使用的节点前，请先配置可替代的解析服务器。旧版 Clash 的 `nameserver-policy` 每个域名只能指定一个服务器。单项列表会在应用时转换，多项列表需要手动调整。
* 代理页和托盘会隐藏标有 `hidden` 的组。支持固定的自动测速组和故障转移组可手动固定节点，也可选择“恢复自动选择”。Mihomo 策略组的 `icon` 支持单个表情符号、内嵌图片和 HTTPS 图片。代理页默认加载在线图标，图片服务器需要支持跨域加载。在“设置 → 代理”中关闭“允许在线策略组图标”后，代理页不再请求在线图片或显示占位符，表情和内嵌图片仍会显示。
* 从通用页 DNS 查询旁的“**Mihomo 运行状态**”查看内存用量、已提交值和核心当前值，临时切换规则、查看命中次数与最近命中及未命中时间、分别清理 DNS 与 Fake-IP 缓存。这里的开关不会写回配置。更新 Geo 数据前请确认配置中的下载来源，核心只更新已启用的数据库。原有 GeoIP 更新入口只管理 `Country.mmdb`。
* 启用通用页 TUN 时，生成的 `tun` 和 `dns` 会整段替换原配置中的对应段落。之后 YAML Mixin 仍会替换同名顶层字段。Mihomo 的 `respect-rules` 和代理节点解析策略需要设置 `proxy-server-nameserver`。Linux 的 Auto Redir 路由地址集需要引用配置中的 `ipcidr` 规则集。
* 旧版 Clash 的 Script 路由与 `relay` 组无法直接交给此版 Mihomo。需要沿用原行为时可选旧核。只有配置声明了规则、留下 `mode: script` 且没有脚本逻辑时，Mihomo 才会临时改用 Rule，不修改源文件。
* 切回旧版 Clash 时，动态组只使用 `proxies` 和 `use` 指定的成员。每个域名的 `nameserver-policy` 只能使用一个解析地址。缺少可用成员或需要在多个解析地址中取舍时，应用会提示修改配置。
* 旧版 Clash 会忽略额外监听器和部分网络设置。带 `src` 的 `IP-CIDR`、`IP-CIDR6` 在提交时转为 `SRC-IP-CIDR`，原文件不变。带 `src` 的 `GEOIP`、`RULE-SET` 会阻止加载，避免旧核心按目标地址分流。
* 现有构建目标为 Windows、Linux 和 macOS 各自的 x64、ARM64 版本。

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

[贡献指南](CONTRIBUTING.md)介绍如何从一个界面问题找到源码、运行测试和提交 PR。桌面应用使用 Electron、Vue 3、Vue Router 4 和 Vuex 4。测试支持 Node.js 18 及以上版本，打包需要 22.12 及以上版本。

在仓库根目录安装依赖，再验证一个配置页面的操作。

```sh
npm ci
node --test app/test/unit/profiles-page-options.test.js
```

安装会准备应用依赖并生成界面资源。修改界面后可按[本地运行指南](docs/development/local-runtime.md)用匹配的原版 Electron 执行 `npm run dev:smoke -- "<Electron 可执行文件路径>"`，使用临时数据检查固定场景。普通源码启动会使用真实配置和系统功能。

提交前运行 `npm test`。完整测试会准备各平台的原生资源，首次可能需要联网。另见[测试指南](docs/development/testing.md)、[功能开发指南](docs/development/extending-electron.md)和[文档目录](docs/README.md)。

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
