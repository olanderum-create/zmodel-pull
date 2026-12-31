# ZCode 模型拉取注入（zmodel-pull）

给 Windows 上的 **ZCode** 模型设置页增加「⚡ 拉取模型」按钮：一键从当前自定义供应商的 `/models` 接口拉取模型列表，并从 [models.dev](https://models.dev) 匹配上下文窗口 / 最大输出 / 图片能力，写入 ZCode 的模型配置。

> 通过向 ZCode 的 `app.asar` 注入一小段启动代码实现，**不是** ZCode 官方功能。当前适配并测试于 **ZCode 4.2.4 (win-x64)**。仅供学习、研究与个人使用，请先阅读文末免责声明。

## 功能

- 在模型设置页的「+ 添加模型」旁注入「⚡ 拉取模型」按钮
- **默认自动跟随当前打开的供应商**：优先读取详情表单中的 Base URL 输入值，其次识别选中项/标题文本；弹窗顶部有「供应商」下拉，可随时手动切换
- 拉取模型列表，自动匹配 models.dev 能力目录（上下文、输出上限、是否支持图片）
- 弹窗支持搜索、全选 / 清空 / 仅选新模型（搜索时只作用于筛选结果）、新模型 / 已存在标签、`Esc` 关闭、失败重试
- 保存时只新增、不覆盖已有显式配置；可选勾选「移除未勾选的已有模型」实现按所选结果同步
- 写入 `provider_config.json` 前自动备份，使用原子写入；自动只保留最近 10 个 `.bak-zmodel-*` 备份
- 本地桥接服务 `127.0.0.1:47851` 带随机 token 鉴权（token 随注入脚本传给当前窗口）
- 安装脚本自动探测 ZCode 安装目录、Python 与 ZCode 数据目录，无需手工改路径

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11 (x64) |
| ZCode | 4.2.4（其他版本未验证，页面结构或按钮文本变化可能导致按钮不出现） |
| Python | 3.8+（只用标准库，无需 pip 安装依赖） |
| Node.js | 不需要单独安装（服务运行在 ZCode 内置的 Electron/Node 中） |

## 安装

1. 先安装并打开过 **ZCode 4.2.4**，在「模型设置」中至少配置一个自定义供应商（有 Base URL 与 API Key）。
2. **完全退出 ZCode**（包括托盘图标右键退出）。
3. 下载或克隆本仓库到任意一个**固定目录**（不要放在临时目录；安装后不要移动或删除该目录，因为注入记录的是此目录的绝对路径。若移动了，重新运行一次 `install.bat` 即可）。
4. 双击 `install.bat`（或中文入口 `安装注入.bat`）。
   - 脚本会自动找 Python 3、ZCode 安装位置和 `provider_config.json`；
   - 结果会保存在本机的 `local-config.json`（此文件已被 `.gitignore` 忽略，不会提交）。
5. 启动 ZCode → 设置 → 模型设置 → 选择一个自定义供应商 → 点击模型列表旁的「⚡ 拉取模型」。

### 找不到 ZCode / Python 时

在最后一个命令窗口（或系统环境变量）里设置：

- `ZCODE_ASAR`：指向 `...\resources\app.asar` 或 ZCode 安装目录，例如 `C:\Program Files\ZCode\resources\app.asar`
- `ZMODEL_PY`：指向可用的 `python.exe`

然后再运行 `install.bat`。也可以手动执行：

```bat
python patch_asar.py status
python patch_asar.py install --asar "C:\Program Files\ZCode\resources\app.asar"
```

`--asar` 可以填 `app.asar`、`ZCode.exe` 或 ZCode 安装目录。

## 使用说明

- 打开某个供应商的模型设置页，点「⚡ 拉取模型」：
  - 弹窗默认自动识别**当前正在查看的供应商**（例如右侧详情显示“自用2”，就拉取自用2）；顶部「供应商」下拉可手动切换。
  - 模型列表显示每个模型的上下文、输出上限、图片能力以及「新模型」/「已存在」标签。
  - 默认全选所有拉取到的模型，点击「确认添加并保存」即新增模型（不会覆盖已有显式配置）。
  - 勾选底部的「移除未勾选的已有模型」后，保存会按当前勾选结果同步：该供应商下已添加但未勾选的模型会被移除。
- 保存后弹窗会刷新页面；若列表没有更新，完全退出并重开 ZCode。
- 供应商的 `/models` 返回 401/404 时，通常是该供应商不支持模型列表接口或 Key 无权限，可直接换一个供应商测试。

## 还原 / 升级

- **还原原版**：完全退出 ZCode，双击 `restore.bat`（等价于 `python patch_asar.py restore`），会用 `app.asar.bak-zmodel` 还原并重开 ZCode。
- **ZCode 升级后**：升级会覆盖 `app.asar`，注入会失效。请完全退出 ZCode 后重新运行 `install.bat`；脚本检测到未注入的新版 `app.asar` 会自动刷新备份再注入。
- **移动了项目目录**：运行 `install.bat` 会提示“检测到旧注入路径”，并基于未注入备份重新注入（不要手动删除备份）。

## 常见问题

- **按钮没出现**：确认 ZCode 已完全重启；当前页面是否有「添加模型」按钮（只有模型设置页的供应商详情会出现）；ZCode 版本是否为 4.2.4。页面文本变化时可在 `zmodel-overlay.js` 的 `findAddButton()` 中补充按钮文案。
- **端口被占用**：本地桥接固定使用 `127.0.0.1:47851`。若被其它程序占用，可在 `inject-main.cjs`、`zmodel-server.cjs`、`zmodel-overlay.js` 三处同时改成其它端口。
- **安全软件告警**：注入会修改 ZCode 的 `app.asar`，可能被杀毒软件/安全策略提示，请自行判断是否使用。
- **数据与隐私**：工具只在本机读取/写入 `provider_config.json`，不会把 API Key 打印到日志或上传；运行时会请求当前供应商的 `/models` 与 `https://models.dev/models.json`。

## 项目结构

| 文件 | 作用 |
| --- | --- |
| `patch_asar.py` | 自动探测 ZCode 安装位置，备份并注入/还原 `app.asar`，写入 `local-config.json` |
| `inject-main.cjs` | 注入到 ZCode 主进程的启动代码：启动本地服务、生成 token、给窗口注入前端脚本 |
| `zmodel-server.cjs` | 本地 HTTP 桥（`/state` `/sync` `/apply`），带 token 鉴权 |
| `zmodel-overlay.js` | 页面端脚本：注入「⚡ 拉取模型」按钮和选择弹窗 |
| `zmodel_pull.py` | 请求供应商 `/models`、匹配 models.dev、读写 `provider_config.json` |
| `install.bat` / `安装注入.bat` | 安装入口（自动找 Python 与 ZCode） |
| `restore.bat` | 还原原版 `app.asar` |
| `apply_on_exit.py` | 可选遗留工具：配合 `patch_asar.py build` 在 ZCode 退出后替换 asar |

本机探测结果 `local-config.json`、日志、备份目录 `backup-*/`、`__pycache__` 均不会提交到 Git。

## 上传到 Git

```bash
git init
git add .
git commit -m "feat: ZCode model pull injection tool for Windows"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

> 提交前请确认没有 `local-config.json`、`provider_config.json`、`*.log` 等本机文件进入暂存区（`.gitignore` 已默认忽略）。

## 免责声明

- 本项目与 ZCode 官方无关，不包含 ZCode 的任何程序文件、商业模型或 API Key。
- 修改第三方软件可能违反其许可协议或服务条款，并可能因版本更新而失效；请在遵守相关协议与当地法律的前提下使用。
- 软件按“原样”提供，作者不对数据丢失、账号风险或软件损坏承担责任；使用前请自行保留备份。
