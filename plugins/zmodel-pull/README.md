# ZModel Pull

ZCode 插件：在「模型设置 → 自定义供应商」的模型列表旁增加「⚡ 拉取模型」按钮。

- **默认跟随当前打开的供应商**：读取详情表单中的 Base URL / 选中项 / 标题来识别；顶部「供应商」下拉可手动切换
- 拉取供应商 `/models` 列表，并从 [models.dev](https://models.dev) 匹配上下文窗口、最大输出、图片能力
- 支持搜索、全选 / 清空 / 仅选新模型（搜索时只作用于筛选结果）、「新模型 / 已存在」标签、`Esc` 关闭、失败重试
- 仅新增写入、不覆盖已有显式配置；可选「移除未勾选的已有模型」同步模式
- 保存前自动备份（最多保留最近 10 个 `.bak-zmodel-*`）并原子写入
- 本地桥接服务只监听 `127.0.0.1:47851`，接口需要随机 token

## ⚠️ 重要的事情说三遍

1. 安装/更新插件或 ZCode 升级覆盖 `app.asar` 后，必须先打开/恢复一个会话触发自动修复，再完全退出 ZCode（托盘退出）重新打开，功能才会生效。
2. 添加插件市场报 `fetch failed`，是 `api.github.com` / `github.com` 的 DNS 污染或网络问题，请走代理或修改 hosts。
3. 仅适配 ZCode 4.2.4（Windows）；修改 `app.asar` 前会自动保留备份。

注意事项（第 2 遍）：先进入/恢复一个会话触发自动修复 → 完全退出 ZCode → 重新打开；市场 `fetch failed` 请走代理或改 hosts；仅适配 ZCode 4.2.4 Windows。

注意事项（第 3 遍）：先进入/恢复一个会话触发自动修复 → 完全退出 ZCode → 重新打开；市场 `fetch failed` 请走代理或改 hosts；仅适配 ZCode 4.2.4 Windows。

## 安装与生效

1. 在 ZCode → 设置 → 插件 → 添加市场，粘贴本仓库地址（`https://github.com/olanderum-create/zmodel-pull#plugin-releases`）。
2. 安装 **ZModel Pull** 插件。
3. 打开或恢复一个会话（回到工作区，进入任意任务或新建任务，让 `SessionStart` hook 运行；**只在设置页停留不会触发 hook**）：插件的 hook 会自动检查并注入（会修改 ZCode 的 `app.asar`）；如 ZCode 正在运行无法直接替换，会自动排定补丁并在完全退出后完成替换。
4. **完全退出 ZCode（托盘右键退出）再重新打开**，注入生效。
5. 设置 → 模型设置 → 选择一个自定义供应商 → 点击模型列表旁的「⚡ 拉取模型」。

## 更新与还原

- **ZCode 升级后**：官方会覆盖 `app.asar`，保持插件启用，打开或恢复会话即可自动修复，再完全退出并重开 ZCode。
- **插件更新/目录变化后**：会话启动时会检测到注入路径变化并自动重新注入，完全退出后重开 ZCode 即可。
- **还原**：完全退出 ZCode 后，在插件目录运行 `python patch_asar.py restore`（使用 `.bak-zmodel` 备份还原；没有系统 Python 时可用 ZCode 的 `zcode-python`），或者重新安装 ZCode。

> 本插件不是 ZCode 官方插件，通过修改 `app.asar` 实现功能，请自行评估风险。仅适配 ZCode 4.2.4 (Windows)，其他版本未验证。

## 鸣谢与原作者

- **原作者**：[ByteRax](https://github.com/ByteRax)、[xhwxt](https://github.com/xhwxt)
- **原项目**：[ByteRax/zcode-token-usage-statusbar](https://github.com/ByteRax/zcode-token-usage-statusbar)（fork 自 [xhwxt/zcode-token-usage-statusbar](https://github.com/xhwxt/zcode-token-usage-statusbar)）
- **社区**：[LINUX DO](https://linux.do/)

感谢原作者与社区的无私分享；本人能力有限，本项目只是学习交流作品，需要魔改的朋友请自行 fork 修改。
