# zmodel-pull — ZCode 模型拉取插件

给 Windows 上的 **ZCode** 模型设置页增加「⚡ 拉取模型」按钮的 ZCode 插件：一键从当前自定义供应商的 `/models` 拉取模型列表，从 [models.dev](https://models.dev) 匹配上下文窗口 / 最大输出 / 图片能力，并写回 ZCode 的模型配置。

## 鸣谢与原作者

- **原作者**：[ByteRax](https://github.com/ByteRax)、[xhwxt](https://github.com/xhwxt)
- **原项目**：[ByteRax/zcode-token-usage-statusbar](https://github.com/ByteRax/zcode-token-usage-statusbar)（fork 自 [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar)）
- **社区**：[LINUX DO](https://linux.do/)

本项目的插件形态、插件市场结构、`SessionStart` 自动注入/修复与退出后替换等思路参考了原项目，在此感谢原作者与社区的无私分享。本人能力有限，本项目只是学习交流作品，需要魔改的朋友请自行 fork 修改。

> 非 ZCode 官方插件。通过「ZCode 插件 + SessionStart hook 自动修改 `app.asar` 注入」实现，当前适配并测试于 **ZCode 4.2.4 (win-x64)**。仅供学习、研究与个人使用，请先阅读文末免责声明。

## 界面截图

模型设置页：模型列表旁的「⚡ 拉取模型」按钮

<img src="docs/screenshots/model-pull-button.png" width="760" alt="模型列表旁的 ⚡ 拉取模型按钮">

点击后的模型选择弹窗（默认跟随当前打开的供应商，可手动切换）：

<img src="docs/screenshots/model-pull-modal.png" width="720" alt="选择要同步的模型弹窗">

## ⚠️ 重要的事情说三遍（务必看完再装）

### 注意事项（第 1 遍）

1. **安装/更新插件、或 ZCode 升级覆盖 `app.asar` 后，必须先进入/恢复一个会话（回到工作区，进入任意任务或新建任务），看到“已排定注入”提示后，再完全退出 ZCode（托盘图标右键退出，只关窗口不算；任务管理器里不能有 ZCode 进程）并重新打开，功能才会生效。**
2. **如果“添加插件市场”报 `Failed to materialize public GitHub plugin source archive ... fetch failed`，是本机 `api.github.com` / `github.com` 被 DNS 污染或网络不通；请开代理，或在 hosts 里指向真实 IP（详见[常见问题](#常见问题)）。**
3. **本项目仅适配 ZCode 4.2.4（Windows），会修改 `app.asar`（自动保留 `.bak-zmodel` 备份）；请确认信任本项目再使用。**

### 注意事项（第 2 遍）

1. 安装/更新插件、或 ZCode 升级覆盖 `app.asar` 后，必须先进入/恢复一个会话触发自动修复，再完全退出 ZCode 并重新打开，功能才会生效。
2. 添加插件市场报 `fetch failed`，是 `api.github.com` / `github.com` 的 DNS 污染或网络问题，请走代理或修改 hosts。
3. 仅适配 ZCode 4.2.4（Windows）；修改 `app.asar` 前会自动保留备份。

### 注意事项（第 3 遍）

1. 安装/更新插件、或 ZCode 升级覆盖 `app.asar` 后，必须先进入/恢复一个会话触发自动修复，再完全退出 ZCode 并重新打开，功能才会生效。
2. 添加插件市场报 `fetch failed`，是 `api.github.com` / `github.com` 的 DNS 污染或网络问题，请走代理或修改 hosts。
3. 仅适配 ZCode 4.2.4（Windows）；修改 `app.asar` 前会自动保留备份。

## 功能

- 在模型设置页「+ 添加模型」旁注入「⚡ 拉取模型」按钮
- **默认自动跟随当前打开的供应商**：优先读取详情表单的 Base URL 输入值，其次选中项/标题；顶部「供应商」下拉可随时手动切换
- 拉取模型列表，自动匹配 models.dev 能力目录（上下文、输出上限、是否支持图片）
- 弹窗支持搜索、全选 / 清空 / 仅选新模型（搜索时只作用于筛选结果）、新模型 / 已存在标签、`Esc` 关闭、失败重试
- 保存时只新增、不覆盖已有显式配置；可选勾选「移除未勾选的已有模型」按所选结果同步
- 写入 `provider_config.json` 前自动备份（最多保留最近 10 个 `.bak-zmodel-*`），使用原子写入
- 本地桥接服务 `127.0.0.1:47851` 带随机 token 鉴权；模型拉取/保存逻辑全部在 ZCode 内置 Node 中完成，**不需要单独安装 Python 或 Node.js**（插件 hook 使用 ZCode 自带的 `zcode-python`）

## 安装（与 ZCodeBox 相同的插件市场体验）

1. 先安装 **ZCode 4.2.4 (Windows)** 并打开过一次，在「模型设置」中至少配置一个自定义供应商（有 Base URL 与 API Key）。
2. 在 ZCode 中打开：**设置 → 插件 → 添加市场**，粘贴：
   ```
   https://github.com/olanderum-create/zmodel-pull#plugin-releases
   ```
   （如果提示风险确认，勾选已了解风险；也可以使用 `https://github.com/olanderum-create/zmodel-pull#main`。）
3. 在插件市场中安装 **ZModel Pull**。
4. **打开或恢复一个会话**（回到工作区，进入任意任务或新建任务，让 `SessionStart` hook 运行；**只在设置页停留或只重启不会触发 hook**）：插件的 `SessionStart` hook 会自动检查 `app.asar` 是否已注入；未注入或注入路径过期时会自动安装/修复（会修改 ZCode 的 `app.asar`）。
   - 若 ZCode 正在运行、Windows 文件锁导致无法立即替换，hook 会启动独立的退出后 watcher，等 ZCode 完全退出后自动完成替换，无需手动重试。
5. **完全退出 ZCode（托盘图标右键退出，只关窗口不算）并重新打开**。
6. 设置 → 模型设置 → 选择一个自定义供应商 → 点击模型列表旁的「⚡ 拉取模型」。

### 以后 ZCode 升级了怎么办？

官方更新会覆盖 `app.asar`，注入会失效。保持插件启用，打开或恢复一个会话即可自动修复（同样会自动排定退出后替换），再完全退出并重开 ZCode 即可。

### 移动/更新了插件目录？

插件会检测到注入行指向的 `inject-main.cjs` 路径变化（`stale`），自动基于未注入备份重新注入，重启 ZCode 生效。

## 使用说明

- 打开某个供应商的模型设置页，点「⚡ 拉取模型」：
  - 弹窗默认自动识别**当前正在查看的供应商**（右侧详情显示哪个供应商，就拉哪个）；顶部「供应商」下拉可手动切换。
  - 模型列表显示每个模型的上下文、输出上限、图片能力以及「新模型」/「已存在」标签。
  - 默认全选所有拉取到的模型，点「确认添加并保存」会新增模型（不覆盖已有显式配置）。
  - 勾选底部「移除未勾选的已有模型」后，保存会按当前勾选结果同步：该供应商下已添加但未勾选的模型会被移除。
- 保存后弹窗会刷新页面；若列表没有更新，完全退出并重开 ZCode。
- 供应商 `/models` 返回 401/404 时，通常是该供应商不支持模型列表接口或 Key 无权限，可换一个供应商测试。

## 还原

- **还原原版**：完全退出 ZCode 后，在插件目录运行 `python patch_asar.py restore`（或 `zcode-python patch_asar.py restore`），会用 `app.asar.bak-zmodel` 还原；之后重开 ZCode。
  - 插件位于 ZCode 的插件安装目录，或直接在本仓库运行 `python plugins/zmodel-pull/patch_asar.py restore`。
- 卸载插件本身**不会**自动移除已注入的 `app.asar`（与 ZCodeBox 相同），需要按上面方式还原，或覆盖重装 ZCode。

## 常见问题

- **装完插件后没有提示/按钮没出现**：确认已打开或恢复一个会话触发 `SessionStart` hook；确认之后已**完全退出并重开** ZCode；确认页面有「添加模型」按钮（只有模型设置页的供应商详情会出现）；ZCode 版本是否为 4.2.4。页面文案变化时可在 `plugins/zmodel-pull/zmodel-overlay.js` 的 `findAddButton()` 中补充按钮文案。
- **退出后替换时弹出黑色终端窗口？** 0.2.1 及更早版本的退出后 watcher 会弹出控制台窗口；0.2.2 起改用 pythonw/无窗口方式启动，不再弹窗，请更新插件。看到该窗口说明补丁正在等待 ZCode 完全退出（托盘右键退出），退出后会自动替换并关闭。
- **自动注入失败**：查看插件目录下 `patch_asar.log` / `pending_apply.log`；重启 ZCode 会在新会话再次自动重试。也可以在完全退出 ZCode 后手动运行 `python plugins/zmodel-pull/patch_asar.py install`（需要系统 Python）。
- **端口被占用**：本地桥接固定使用 `127.0.0.1:47851`。若被其它程序占用，可在 `inject-main.cjs`、`zmodel-server.cjs`、`zmodel-overlay.js` 三处同时改成其它端口。
- **安全软件告警**：注入会修改 ZCode 的 `app.asar`，可能被杀毒软件/安全策略提示，请自行判断是否使用。
- **添加插件市场报 `fetch failed`**：在终端执行 `curl https://api.github.com/` 和 `curl https://github.com/` 测试；如果失败，说明本机 `api.github.com` / `github.com` 被 DNS 污染或网络不通。可以开启代理，或以管理员权限在 `C:\Windows\System32\drivers\etc\hosts` 添加真实 IP（例如本机验证可用的 `20.205.243.168 api.github.com`、`20.205.243.166 github.com`，IP 可能变化，以实际可 ping 通的为准）。
- **数据与隐私**：工具只在本机读取/写入 `provider_config.json`，不会把 API Key 打印到日志或上传；运行时会请求当前供应商的 `/models` 与 `https://models.dev/models.json`。

## 项目结构

| 文件 | 作用 |
| --- | --- |
| `marketplace.json` | ZCode 插件市场清单（添加市场地址时读取） |
| `plugins/zmodel-pull/.zcode-plugin/plugin.json` | 插件清单与 `packageLayout.files` |
| `plugins/zmodel-pull/hooks/hooks.json` | `SessionStart` hook 配置（zcode-python → python3 → python → py -3 回退） |
| `plugins/zmodel-pull/hooks/session-start.py` | hook 入口：检测注入状态，自动安装/修复/排定退出后替换 |
| `plugins/zmodel-pull/patch_asar.py` | 探测 ZCode 安装位置，备份/注入/还原 `app.asar`（核心 asar 处理） |
| `plugins/zmodel-pull/pending_apply.py` | ZCode 运行中无法替换时拉起的独立 watcher，退出后自动替换 |
| `plugins/zmodel-pull/inject-main.cjs` | 注入到 ZCode 主进程的启动代码：启动本地服务、生成 token、给窗口注入前端脚本 |
| `plugins/zmodel-pull/zmodel-server.cjs` | 本地 HTTP 桥 + 模型拉取/保存（纯 Node，无外部依赖） |
| `plugins/zmodel-pull/zmodel-overlay.js` | 页面端脚本：注入「⚡ 拉取模型」按钮和选择弹窗 |
| `plugins/zmodel-pull/zmodel_pull.py` | 可选独立 CLI（开发调试用，插件运行不依赖它） |
| `scripts/update_manifest.py` | 发布前更新 `packageLayout.files` |

本机探测结果 `local-config.json`、日志、备份目录 `backup-*/`、`__pycache__` 均不会提交到 Git。

## 手动安装 / 开发调试（可选）

插件 hook 会自动完成注入，一般不需要下面的命令（需要系统 Python，且 `install`/`restore` 前需完全退出 ZCode）：

```bat
python plugins\zmodel-pull\patch_asar.py status
python plugins\zmodel-pull\patch_asar.py install
python plugins\zmodel-pull\patch_asar.py restore
```

`--asar` 可指定 `app.asar`、`ZCode.exe` 或 ZCode 安装目录；也可用环境变量 `ZCODE_ASAR` / `ZMODEL_ASAR` 或 `ZCODE_PROVIDER_CONFIG` 覆盖自动探测。

## 更新仓库

本仓库地址：**https://github.com/olanderum-create/zmodel-pull**（`main` 与 `plugin-releases` 两个分支内容相同）。

修改代码后，在仓库目录执行：

```bat
git push origin main
git push origin main:plugin-releases
```

- `plugin-releases` 分支与 `main` 内容相同，专门作为 ZCode 插件市场地址的稳定引用：`https://github.com/olanderum-create/zmodel-pull#plugin-releases`。
- ZCode 添加市场时是直接读取该分支根目录的 `marketplace.json` 与 `plugins/zmodel-pull/`，所以**不需要** GitHub Release 或 CI；每次更新代码后重新执行上面两条 push 命令即可。
- 修改插件文件后，先运行 `python scripts/update_manifest.py` 更新 `packageLayout.files`，再提交。
- 提交前确认没有 `local-config.json`、`*.log`、`backup-*/`、`__pycache__` 等本机文件进入暂存区（`.gitignore` 已默认忽略）。
- 提交作者邮箱会显示在公开仓库的提交记录中，如不想公开，请在推送前修改 `git config user.email` 并 `git commit --amend --reset-author --no-edit`。

## 免责声明

- 本项目与 ZCode 官方无关，不包含 ZCode 的任何程序文件、商业模型或 API Key。
- 本项目通过修改 ZCode 的 `app.asar` 实现界面注入；修改第三方软件可能违反其许可协议或服务条款，并可能因版本更新而失效；请在遵守相关协议与当地法律的前提下使用。
- 软件按“原样”提供，作者不对数据丢失、账号风险或软件损坏承担责任；使用前请自行保留备份。
