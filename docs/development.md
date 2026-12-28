# RouterAPI 运行与验收

首次上线见[部署指南](部署指南.md)。升级、回滚与排障见[维护指南](维护指南.md)。页面、接口和数据流见[仓库架构](仓库架构.md)。

本项目是独立部署的模型工作空间。它使用自有用户库、SOCKS5H 线路，以及支持 Models 和 Responses 的 HTTPS 上游。登录、密钥和邀请仅对当前实例有效。没有参考站的数据同步，也不接收第三方网站的密码、Cookie 或会话令牌。

## 启动

在项目根目录使用 Node.js 22.15 以上的 22.x 版本或 Node.js 24+ 和 npm。Node.js 22 可能打印内置 SQLite 的实验性接口提示。

```bash
npm ci
npm run build
npm start
```

打开 [本机工作台](http://127.0.0.1:5173/) 或 [接入指南](http://127.0.0.1:5173/guide)。端口被占用时可用 `PORT=5180 npm start`。前端和接口必须来自同一实例。单独托管 `dist/` 无法处理会话或调用上游。

- 开发时运行 `npm run dev`。`npm run preview` 用于检查构建结果。这两个命令也使用真实服务和数据库，默认与 `npm start` 共享数据目录。切勿把开发服务暴露到公网。
- **第一次在服务器本机访问**时，创建管理员账号。使用当前实例的独立密码，至少 8 个字符。远程管理可先通过 SSH 本地端口转发连接回环地址。完成初始化后再启用外部反向代理。
- 管理员在「个人设置」生成单次 CDK。已注册用户也可通过「邀请注册」分享免码链接或二维码。链接可重复使用，重置后旧链接立即失效。初始名额为 10，每名受邀者首次质检通过后增加 2 个名额。邮箱作为工作空间登录标识，暂未接入邮件验证或找回密码。连接 ChatGPT 套餐后仍使用原有工作空间身份登录。
- 可在「个人设置」绑定 TOTP。请备份验证器密钥。启用或关闭会注销其他会话，修改密码会注销所有会话。动态码使用过后需等待下一组。

## ISP 监控与备用线路

在[我的 ISP](http://127.0.0.1:5173/proxy)查看每条线路的健康状态、最近一次成功检测的出口 IP 和延迟、连续失败次数，以及上次检测和预计下次检测时间。检测到 IP 变化时还会显示原 IP 和发现变更的时间。「刷新状态」读取最新记录，「重新检测」立即通过该代理检测出口。

- **定时检测**默认每 5 分钟一次。可逐条选择关闭或每 1、5、15、30、60 分钟一次。服务运行时即使关闭浏览器也会检测。服务端分批执行，实际时间可能晚于预计时间。关闭后仍可手动检测，授权和保存线路策略时也会按需复检。出口检测不调用模型，不消耗模型额度。
- **模型请求统计**从升级后开始，按实际使用的线路累计 API Key 和 ChatGPT 的推理、质检及模型测试请求。发送后取消的请求计入错误。成功率和错误率以尝试次数为分母，平均耗时包含失败请求。没有请求时显示「—」。授权、读取模型目录、检测出口和未绑定 ISP 的直连请求不计入线路统计。

要设置备用出口，先保存第二条线路，再到[我的号池](http://127.0.0.1:5173/accounts)打开对应账号的「线路管理」。选择不同于主线路的备用线路和切换策略，核对出口后勾选确认，点击「保存线路」。需要删除线路时，先解除相关账号的主用和备用绑定。

| 切换策略         | 新请求使用的线路                                                 |
| ---------------- | ---------------------------------------------------------------- |
| 仅主线路（默认） | 只用主线路。主线路不可用时停止该账号的调用。                     |
| 自动切换         | 主线路不可用时使用可用的备用线路。主线路恢复后，新请求自动切回。 |
| 仅备用线路       | 只用备用线路。主线路恢复后仍使用备用线路，直到手动切换。         |

每次发起请求前依据最近的检测记录选择出口。API Key 主线路只要求健康，更换主线路时会复检。ChatGPT 主线路的出口 IP 必须与主授权记录一致，更换主线路或确认新 IP 需要重新授权。两类账号保存备用线路时都会复检并锁定其出口 IP，IP 变化后需在「线路管理」重新核对并保存。成功替换 API Key 账号或重新授权 ChatGPT 后，原备用绑定会清除，策略恢复为「仅主线路」。

如果当前策略下没有可用出口，绑定账号会停止调用，不会回退直连。连接失败、超时或中途断流不会触发备用线路重发。可到「我的 ISP」重新检测，再到「我的号池」查看当前出口。

## 连接个人 ChatGPT 套餐

在同一台电脑上运行 RouterAPI 和浏览器。个人套餐有两种连接方式，均由 OpenAI 在系统浏览器中完成登录。发送消息、主动质检或用专用密钥调用套餐 API 时会消耗套餐额度。读取状态、管理授权和刷新额度不会发起推理。

**账号的网络出口**取决于连接时是否绑定 ISP。主授权时，RouterAPI 通过选定的 SOCKS5H 主线路兑换授权码并获取签名验证公钥（JWKS）。保存后，令牌续期和撤销、模型目录、质检、网页和终端对话、套餐 API 的上游请求都按[账号线路策略](#isp-监控与备用线路)访问固定的 OpenAI HTTPS 接口。未绑定的个人连接由本机直连。浏览器代理需自行配置，独立运行的 Codex app-server 也不会自动使用此线路。

### 从「我的号池」确认出口并连接

在 [我的号池](http://127.0.0.1:5173/accounts) 点击「添加账号」或空列表中的「连接 ChatGPT 账号」。首次使用先到「我的 ISP」保存已验证的线路。

1. **确认出口**　核对线路、IP、上次检测和账号数。多条健康线路可选，默认优先。自行设置浏览器代理后勾选确认。服务端再经该线路检测出口，IP 改变时需要重新确认。检测结果只能证明服务端代理的出口，浏览器代理由你自行设置。配置的检测服务若提供两位国家代码，页面会一并展示。
2. **RouterCli 主授权**　再次确认浏览器出口，再点击「生成 RouterCli 授权链接」。当前浏览器使用该线路时可直接点击 **Continue with ChatGPT**，也可以复制一次性本机链接，在同一台电脑上已配置代理的另一个浏览器打开。确认 OpenAI 授权页的应用名为 RouterAPI。浏览器必须能直接访问本机回环地址。授权会自动返回本机，然后回到原弹窗核对进度。不要向任何人提供链接、密码、验证码或回调地址。
3. **OS OAuth 管理授权**　核对邮箱后选择「保存主授权并继续 OS OAuth」。主授权会先保存到本机。接着选择「开始 OS OAuth 授权」和「打开 Codex 授权页」，按 [Codex app-server 公开登录流程](https://learn.chatgpt.com/docs/app-server) 独立登录相同的账号和工作区。回到弹窗查看额度、确认工作区并点击「保存管理授权」。也可点「仅保存主授权」，以后在账号行点「管理授权」补办。

### 自动查询剩余额度

- [参考站](https://pool.g-c.cc/changelog)把主授权与管理权限分开。这里沿用步骤名称，使用本机 Codex 的公开账号接口，未使用参考站的客户端注册或私有服务。安装 [Codex CLI](https://developers.openai.com/codex/cli)，确保运行 RouterAPI 的系统用户可以执行 `codex app-server --help`。只需安装，原有 Codex 登录不会用于管理授权。
- 本机通过独立的 `CODEX_HOME` 执行 `account/login/start`。浏览器在本机打开一次性链接，Codex 接收回调。RouterAPI 使用 `account/read` 对比两次授权的邮箱。当前可用的公开接口没有返回足以同时核对两边工作区的标识，需要本人在保存前确认。邮箱不同、未返回邮箱、会话不符或超过十分钟都不能绑定。取消管理授权不会删除已保存的主授权。
- 管理授权确认前会首次查询 `account/rateLimits/read`。保存后，服务运行期间约每 5 分钟同步一次，包括关闭浏览器后。也可从「我的号池 → 管理额度」手动刷新。显示每个窗口的剩余百分比、重置时间，及供应商实际返回的点数、可用重置次数。缺失数据保持未知，服务不会消费重置券。
- **Codex 额度与 RouterAPI 可用量可能不同。** 应用限额请到 [ChatGPT 用量设置](https://chatgpt.com/settings/usage) 核对。同步失败时标注上次成功时间并延长重试间隔，最多约一小时。管理身份失效时隐藏旧额度并停止自动查询，可单独重连。点击「断开管理授权」将停止同步、清除额度快照并尝试注销该独立登录。
- Codex 管理登录由 CLI 使用 [本机文件存储](https://learn.chatgpt.com/docs/auth)，位于 `ROUTER_DATA_DIR/codex-sessions/` 下随机命名的私有目录，Unix 目录权限为 `0700`。这些文件可能含明文凭据，须保护数据目录和备份。RouterAPI 不读取该凭据文件，不把 Codex 登录用于号池推理。未确认的临时目录在取消、过期或正常退出时清理，异常退出后由服务再次启动时检查到期清理记录。

**收到回调后如何判断结果**　回调页只确认浏览器已返回本机。服务端收到有效回调后立即向 OpenAI 兑换一次授权码，即使原窗口处于后台也会继续。请回到原弹窗查看结果。「刷新进度」只查询状态，不会重新兑换。账号通过核验后仍需手动确认保存。

- 看到「OpenAI 未接受本次授权码（`invalid_grant`）」时，在原弹窗点击「重新生成授权链接」，只用新链接登录同一个 ChatGPT 账号和工作区。按 [OpenAI 授权码兑换说明](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)，旧码会被丢弃，重试沿用已签发的客户端编号并重新生成校验参数。[这个错误有多种原因](https://www.rfc-editor.org/rfc/rfc6749#section-5.2)，单凭提示无法判断是否超时。
- 若之前关掉了弹窗或刷新了页面，在原浏览器和同一个 RouterAPI 登录会话中重新打开「添加账号」。选择原线路、核对出口、重新勾选确认，点击「继续上次授权」。只有确实要切换 ChatGPT 账号或工作区时，才选「为其他账号或工作区生成链接」。已保存的账号应在原记录上操作「重新授权」。
- 若显示「已沿用上次注册」后仍被拒绝，请先核对原来的 ChatGPT 账号与工作区。确认一致后，可展开「查看诊断信息」，复制注册方式、HTTP 状态、错误码、UTC 时间和可用的请求编号，交给 [OpenAI 支持](https://help.openai.com/en/articles/6614161-how-can-i-contact-support)排查。请勿附带授权链接、回调、Cookie、密码或令牌。
- 如果 OpenAI 授权页提示「所需权限不可用」且不能继续，说明当前所选的账号、工作区和套餐无法为这次连接授予所需权限。OpenAI 可能停在自己的页面，不会向 RouterAPI 发送回调。无需反复刷新或更换链接。回到原弹窗，展开权限说明，选择「结束本次连接」。若在同一弹窗里重试过，等待回调时还可查看上一次兑换的脱敏诊断。
- 「连接窗口有效至」表示本机连接流程的 10 分钟期限。OpenAI 单独校验授权码。弹窗提示连接窗口已过期时，需重新核对出口再生成链接。

**套餐资格与其他接入方式**　登录 ChatGPT 和授予 RouterAPI 使用套餐额度的权限是两个步骤。[OpenAI 开发者快速入门](https://developers.openai.com/siwc/quickstart)在开源客户端接入说明中列出了符合条件的 Plus、Pro 用户。[帮助中心](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)也说明了不同应用和工作区的可用条件。不要仅凭套餐名称判断授权结果。先核对账号和工作区，组织用户可请管理员确认应用权限。有独立上游 API Key 和空余名额时，可在添加账号的权限说明中选择「前往添加 API Key」。这会结束本次连接并打开空表单，仅沿用所选的 ISP 线路。API 用量独立计费。

重新生成使旧链接失效。主授权的授权码和临时令牌只在本机内存中处理，关闭弹窗、刷新整个页面或登出时会尝试清理，异常断开时到期清理。未保存的凭据会尝试撤销。参考 [OpenAI 本机客户端示例](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/packages/local/src/index.ts)，新注册收到有效回调后，服务端将待完成的客户端编号单独保留在内存中，供原会话在 10 分钟内继续。恢复时复检线路和出口 IP。兑换成功、切换到其他注册、注销或服务重启会清除该记录。旧版本已丢弃的编号无法补回。新身份与已绑定的原注册不匹配时会保留旧连接。已绑定的 ISP 在移除连接或重新授权更换线路之前无法删除。

**模型质检**　保存主授权后，在号池中点击「模型质检」，选择模型并明确同意消耗套餐额度。服务端从官方目录核对模型，发起一次随机文本校验，收到完成事件且内容匹配才记为通过。仅当授权正常且已有质检全部通过时，个人连接才进入「正常」分类。上次质检无法保证此刻仍有可用额度。每个模型单独记录结果，重新授权后重新质检。失败不会自动重试或切换账号。用量在「使用记录」中以「ChatGPT 质检」单独列出。

### 本机套餐号池与 API

1. 在「我的号池」选择已完成套餐主授权的账号。点击「模型质检」并确认一次真实调用。选择「加入套餐号池」，核对将要开放的模型并确认。可对自己的多个账号重复此过程。管理授权用于额度展示，可以独立连接或断开。
2. 在[密钥页](http://127.0.0.1:5173/keys?scope=chatgpt)选择「ChatGPT 套餐号池 · 本机」，创建专用密钥。所有本人签发的套餐密钥都可调用同一号池。默认创建的普通密钥和升级前的旧密钥只调用 API Key 账号。两类密钥不能互换，套餐密钥不可用于定时测试或一键导入。
3. 前往[套餐接入指南](http://127.0.0.1:5173/guide?scope=chatgpt)，选择模型，按 cURL、Python 或 Node.js 示例调用。示例从环境变量 `ROUTERAPI_PLAN_KEY` 读取密钥。不要把密钥放入浏览器、公共代码或日志。默认入口为 `http://127.0.0.1:5173/v1`，修改端口后以页面显示为准。
4. 在「使用记录」按「ChatGPT API」筛选。记录密钥名、所选账号的本地标识、模型、状态、用量和耗时，不按平台 API 单价估算费用。停用或删除套餐密钥、移出账号、退出或重新授权都会中断相关调用。上游已处理的部分仍可能计入用量。重新授权需重新连接管理登录、质检并手动入池。

| 本机接口                     | 套餐密钥的行为                                                                                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/models`             | 返回当前已入池账号最近质检通过的模型并集。没有可用模型时返回空列表。                                                                                                 |
| `POST /v1/responses`         | 接收文本或输入数组，按请求返回 JSON 或 SSE。上游固定为官方 HTTPS 接口，强制 `store: false` 与 `stream: true`。普通 JSON 响应提取自完整的 `response.completed` 事件。 |
| `X-RouterAPI-Profile` 请求头 | 可选。指定本人的已入池连接，失效或模型不匹配时终止。未指定时按模型轮流分配独立请求。成功调用也会在响应头返回选中账号的本地标识。                                     |

- 只允许本人在同一台电脑上的客户端调用。套餐请求体限制为 16 MiB。HTTP 多轮会话请在 `input` 提交必要的历史。当前不支持 Compact、`previous_response_id`、`store: true`、`temperature` 等选项，详见[官方限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)。
- 同一请求只发一次，不重放，不回退到 API Key。上游明确拒绝权限或返回 429 时暂停自动分配，须到号池核对授权与额度后处理。按[官方错误说明](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)检查当前账号及应用限额。客户端也应关闭自动重试。不能通过管理授权为不符合条件的账号开通主授权权限。

#### 在套餐接口使用 Codex 子代理

子代理由 Codex 在客户端启动。请确认父会话和子代理所选的模型都在套餐密钥的 `GET /v1/models` 列表中。设置了 `X-RouterAPI-Profile` 时，指定账号须对两个模型都通过质检。

- 网关保留 `collaboration` 命名空间和工具调用编号。对于 `spawn_agent`、`send_message` 和 `followup_task` 返回的可识别明文任务，若上游省略标记，网关会补充 [Codex 使用的明文标记](https://github.com/openai/codex/pull/35845)。子代理的明文消息会转换成带收发方的普通用户消息。
- 依据[套餐接口限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)，网关省略 `prompt_cache_retention`，并从混合工具声明中移除可选的 Responses `tool_search`。只有检索工具或显式指定它时，请改为直接声明需要的工具。
- 旧会话若仍报 `subscription_sharing_unsupported_capability`，且提示含 `agent_message:encrypted_content`，请新建会话重新派发任务。网关不解密、不丢弃已有密文，也不会将不透明的单串参数推定为明文。若新会话仍失败，排查时只需提供错误码、参数名、结构标签和请求编号。

### 不绑定 ISP 的个人连接

打开 [ChatGPT 套餐](http://127.0.0.1:5173/chatgpt)，也可从「我的号池 → 本机对话」或「个人设置 → 管理 ChatGPT 连接」进入。

1. 点击 **Continue with ChatGPT**。浏览器跳转到 `auth.openai.com`，核对应用名 RouterAPI、选择的账号和工作区，阅读套餐权限后自行决定是否继续。不要把链接、验证码或回调地址交给任何人。
2. 完成授权后，浏览器通过临时的 `http://127.0.0.1:<端口>/auth/callback` 回到本机。授权窗口有效期为 10 分钟。授权期间保持本地服务运行，使用原浏览器和工作空间会话。取消或超时后可重新发起。
3. 「套餐已连接」表示 OpenAI 返回了本应用所需的权限。页面读取当前账号可见的模型。若显示「仅身份」，需主动选择再次授权才可使用套餐。连接、切换账号和读取模型目录均不会自动发送推理请求。
4. 选择模型，输入消息后点击发送。Enter 发送，Shift + Enter 换行。只保留本页已完成的对话作为上下文，刷新、切换账号或清空后移除。停止回答前已经使用的额度仍可能计入账单。请在 [ChatGPT 用量设置](https://chatgpt.com/settings/usage) 查看实际用量、应用限额与点数设置。
5. 「退出 ChatGPT」清除所选连接的本机令牌并尝试撤销远端会话，保留注册映射以便重连。「移除连接」同时删除本机注册映射。两者均保留已有统计记录。若远端撤销未确认，可在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」中断开应用。仅退出 RouterAPI 工作空间会保留加密的 ChatGPT 连接。

[官方说明](https://learn.chatgpt.com/docs/sign-in-with-chatgpt)区分身份登录与套餐权限。使用套餐受账号资格、工作区策略、可用模型和额度限制。RouterAPI 采用 [本地应用动态注册](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)，无须复制其他应用的授权参数，也不需要平台 API Key。首次授权保存本机标识和签发的客户端编号，后续连接使用新生成的 PKCE、state 和 nonce。服务端按 [官方账号与会话流程](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)验证身份、加密保存凭据并串行换取新的令牌。

未绑定 ISP 的个人连接直连 OpenAI 的 [Models 和 Responses](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)。每次发送当前文本历史，使用 `store: false` 和 `stream: true`，收到 `response.completed` 才计为完成。详情见 [接口限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)。本机记录请求状态和返回的 Token 用量，不按 API 单价估算套餐费用。个人套餐 API 独立于 API Key 账号调度、工具导入和定时测试。

**部署范围**　仅用于个人本机工作空间。配置了 `ROUTER_PUBLIC_ORIGIN` 或使用反向代理时，套餐功能关闭。浏览器在其他机器上时，回环回调无法到达运行服务的主机。远程托管或付费应用需走 [OpenAI 说明中的单独接入流程](https://developers.openai.com/siwc/token-sharing-open-source)。授权按钮图标取自 [OpenAI 登录按钮资源](https://developers.openai.com/assets/siwc/sign-in-buttons/chatgpt-logo-white.svg)。

### 在本机终端对话

保持 RouterAPI 服务运行，在项目目录的第二个终端中运行以下命令。

```bash
npm run chatgpt
```

服务使用其他端口时可运行 `npm run chatgpt -- --port 5180`，请替换为实际端口。在已连接的套餐页面点击「本机终端」（窄屏先展开「管理账号」），只输入你自己终端显示的 8 位配对码并确认。终端无需获取 OpenAI 令牌。配对码五分钟内可用一次，终端连接最长一小时，切换账号、退出工作空间、断开连接或重启服务会使其失效。每个工作空间同时保留一个配对终端。

- `/models` 读取当前模型列表。`/model 2` 选择列表中第二个模型。
- 输入消息后回车，使用所选套餐发送。终端仅处理文本，不执行命令或读取项目文件。
- `/clear` 清空本次上下文。`/exit` 结束会话，也可在网页点击「断开本机终端」。终端可能保留屏幕滚动历史，请在可信设备操作。

## 通过 API Key 配置网关

1. 在「我的 ISP」填写本人获准使用的 SOCKS5 出口，可粘贴 `socks5h://USERNAME:PASSWORD@HOST:PORT` 或 `HOST:PORT:USERNAME:PASSWORD`。URL 中的特殊字符需按 URL 规则转义。无认证时，用户名与密码同时留空。代理认证本身不提供链路加密，请使用可信网络或受保护的隧道。
2. 点击「检测连接与出口」，核对出口 IP 和延迟，在 5 分钟内保存。最多保存 10 条线路。代理主机解析为允许的 IPv4 后固定使用检测时的地址。若服务商更换地址，请重新添加并在号池中重新绑定。默认线路只影响新增账号的预选。复检失败会暂停对应出口的调度，备用出口由[账号线路策略](#isp-监控与备用线路)决定。
3. 在「我的号池」选择「添加 API Key」，指定别名与线路，核对上游域名并填写上游 API Key。服务端经所选代理读取 `/models`。选择可用于 Responses 的模型，然后确认一次可能计费的质检。质检验证模型的完成状态与随机文本，最多请求 256 个输出 Token。若已知模型 ID，可用「一键自动上号」。失败不会保存新账号，替换失败时原授权仍保留。
4. 在「详情与限额」查看调用时采集的 [上游速率限制](https://developers.openai.com/api/docs/guides/rate-limits)。未返回的字段显示为未知。套餐和到期提醒由用户记录，不影响调度。模型目录包含上游可见的模型，能否调用还取决于接口、模型能力、权限和额度。
5. 在「API 密钥」为每个工具创建独立的工作空间密钥（`rp-` 前缀）。客户端只使用这把密钥。停用或删除密钥会拒绝后续请求并取消关联定时任务，已经发出的请求可能仍会完成并计费。
6. 进入「接入指南」，选择模型、终端和客户端。Codex CLI 配置按页面指引合并到现有 `config.toml`。复制示例时使用占位密钥。导入 [CC Switch](https://github.com/farion1231/cc-switch/blob/main/docs/guides/deeplink-site-integration-guide-en.md) 或 [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools/blob/main/src-tauri/src/modules/external_import.rs) 需要本机安装并注册相应协议，确认后会将工作空间密钥交给对应客户端。外部链接可能被系统记录，请只在可信设备操作。浏览器拦截时可手动导入。
7. 「使用记录」可按时间、密钥、模型、状态等筛选，调整显示列并导出 CSV。仪表盘采用服务端本地时间统计当天数据。使用记录中的时间以浏览器时区展示。

**费用边界**　上游为 OpenAI 时，需要 [OpenAI Platform API Key](https://developers.openai.com/api/docs/quickstart)，API 使用独立计费，详见 [Codex 的 API Key 计费说明](https://developers.openai.com/codex/auth/)。此处的 API Key 调度与上面的个人套餐对话各自计量。发起质检、立即测试、定时测试与正常调用都可能产生真实费用。

## 网关接口

以下说明针对选择「API Key 账号」创建的普通密钥。接口前缀为当前站点的 `/v1`。请求需要 `Authorization: Bearer YOUR_ROUTERAPI_KEY`。

| 方法与路径                   | 行为                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/models`             | 返回当前用户可调度账号的模型并集。可在「接入指南」从上游刷新目录。                                                                            |
| `POST /v1/responses`         | 转发 JSON，支持普通响应与 [SSE 流式响应](https://developers.openai.com/api/docs/guides/streaming-responses)。工具、图文输入等字段会传给上游。 |
| `POST /v1/responses/compact` | 转发 [上下文压缩](https://developers.openai.com/api/reference/resources/responses/methods/compact) 的非流式请求，需要相应上游能力。           |

在 Bash 中用下面的命令检查目录。输入密钥时不回显，也不会把密钥写入命令历史。

```bash
(
  read -rsp '工作空间密钥 ' ROUTER_KEY
  printf '\n'
  printf 'Authorization: Bearer %s\n' "$ROUTER_KEY" |
    curl --fail-with-body -sS -H @- http://127.0.0.1:5173/v1/models
)
```

- JSON 请求体和解压后的内容分别限制为 128 MiB，可接收 gzip、deflate、Brotli、Zstandard 编码。上游非流式响应上限 64 MiB。当前不提供 WebSocket、Chat Completions、独立文件上传或后台任务查询接口。
- 只在同一用户的可用账号内按模型轮询。携带 `previous_response_id` 的请求绑定原账号，绑定最多保留 30 天。原账号不可用时返回 409，不会把会话转交给其他账号。重新授权会清除此账号的既有绑定。
- 上游明确返回 401、429 或 503，且未向客户端写出内容时，可尝试同一用户的下一个可用账号。凭据失效会标记为「掉授权」，限流和过载会进入冷却，若上游指定更长的等待时间则按其要求执行。连接超时或流中断不会重新发送请求。SSE 以完成事件判定成功，连接中断会记录失败。成本记录按上游尝试计数，包含质检、测试及失败尝试。
- 「智商测试」可对三组固定题目选择变体与推理强度，不支持推理强度的模型可使用默认选项。需要用户确认才会发起调用。每个用户可开启一项每小时任务，服务端每 30 秒检查一次，首次在 1 小时后执行，关闭浏览器或退出登录不影响任务。服务重启后，逾期任务只执行一次。每项测试最多保留 24 小时内的 24 份回答。普通模型调用不保存对话正文。

## 配置与数据

在启动 Node.js 进程前设置环境变量。也可用 `node --env-file=/安全目录/router.env --experimental-strip-types server/start.ts` 读取部署环境文件，文件权限应仅允许运行用户读取。不要把任何服务端凭据放入 `VITE_` 变量。

| 变量                       | 默认值和用途                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                     | 独立进程监听 `127.0.0.1:5173`，设置为其他数字可修改端口。                                                                                                                             |
| `ROUTER_DATA_DIR`          | 默认 `.routerapi/`，保存 SQLite 数据与本地主密钥。应使用私有、可持续写入的路径。                                                                                                      |
| `ROUTER_MASTER_KEY`        | 可选。32 个随机字节的 Base64URL 编码。未配置时首次启动生成 `master.key`。使用外部密钥时请在独立密钥管理系统备份。                                                                     |
| `ROUTER_UPSTREAM_BASE_URL` | 默认 `https://api.openai.com/v1`。单个实例绑定一个由管理员指定的可信 HTTPS 上游，不含查询参数。已有账号时更换地址会拒绝启动，请恢复原入口或使用独立数据目录。                         |
| `ROUTER_CHECK_URL`         | 默认 `https://api.ipify.org?format=json`。通过待测代理访问，需返回形如 `{"ip":"203.0.113.1"}` 的 JSON。                                                                               |
| `ROUTER_TRUSTED_PROXIES`   | 默认只允许公网单播 IPv4。确需内网代理时仅填写授权的 `IPv4:端口`，多项用英文逗号分隔。该名单允许所有已注册用户尝试连接其中的代理。                                                     |
| `ROUTER_TIMEOUT_MS`        | 单次上游调用默认 180000 毫秒，可设 5000 至 900000。出口检测 15 秒，模型目录 30 秒。                                                                                                   |
| `ROUTER_PUBLIC_ORIGIN`     | 可选，如 `https://router.example.org`。需为完整的 HTTPS 源，不含结尾斜杠或路径。                                                                                                      |
| `ROUTER_TRUST_REAL_IP`     | 默认为关闭。仅在可信回环反向代理覆盖 `X-Real-IP` 且设置了外部域名时设为 `1`。用于请求来源记录和登录限速。                                                                             |
| `ROUTER_PRICES_JSON`       | 默认 `{}`。按模型 ID 提供每百万 Token 的美元单价，形如 `{"MODEL_ID":{"input":2,"cached":1,"output":8}}`。数值仅为格式示例，缓存价省略时按输入价估算。没有单价或用量时不显示估算总额。 |

公网部署的完整步骤和站点模板见[部署指南](部署指南.md#启用-https)。代理应保留已验证的 Host、覆盖可信客户端 IP、允许 128 MiB 请求体、关闭响应缓冲并设置足够长的超时。示例配置放在已配置证书且只接受指定域名的 Nginx `server` 中。缓冲与头部设置见 [Nginx 代理模块说明](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)。

```nginx
location / {
    proxy_pass http://127.0.0.1:5173;
    proxy_http_version 1.1;
    proxy_set_header Host router.example.org;
    proxy_set_header X-Real-IP $remote_addr;
    client_max_body_size 128m;
    proxy_read_timeout 210s;
    proxy_buffering off;
    access_log off;
}
```

- 将示例域名改成实际域名，确保与 `ROUTER_PUBLIC_ORIGIN` 一致。只使用受信任的域名。部署时不要记录请求体、授权头或包含邀请码的 URL。
- 用户密码以加盐 scrypt 保存。代理凭据、个人 ChatGPT 主授权、额度快照、上游 API Key、工作空间密钥与 TOTP 密钥使用 AES-256-GCM 加密保存。数据库内仍含登录邮箱、资源名称、邀请标识、调用元数据等敏感信息。获得数据库和主密钥的人可以解密所存凭据，请限制服务器访问。
- 备份前停止所有使用该目录的实例。完整备份私有数据目录及配套主密钥，恢复时保持密钥与上游配置一致。丢失主密钥将无法恢复已加密的数据。不要直接替换主密钥或手工删除数据库的 WAL 文件。
- 开发和生产不要同时连接包含真实凭据的同一数据目录。新建隔离开发环境可使用 `ROUTER_DATA_DIR=.routerapi/dev npm run dev`。测试、截图和教学录制使用单独的临时目录。

## 验收与维护

```bash
npm run check
npm test
npm run build
npm run test:e2e
```

- `npm test` 使用 Vitest。集成测试需要 OpenSSL 命令行，临时创建带用户名密码的本机 SOCKS5H 代理、仅测试环境信任的 TLS 上游和隔离数据库。使用官方 OpenAI Node SDK 验证公开协议，不需要公网 API Key。个人套餐测试使用隔离的 OpenAI 替身、临时签名密钥和真实本机回调，禁止访问实际授权页或执行真实推理。主授权测试见 `tests/integration/connection.test.ts`，双授权、额度同步和套餐调度测试见 `tests/integration/plan-pool.test.ts`，浏览器测试见 `tests/e2e/connection.spec.ts`。
- `npm run test:e2e` 自动构建并在 `127.0.0.1:4178` 和 `4179` 启动测试服务与代理，另用临时端口测试独立进程重启。使用 Google Chrome、`CHROMIUM_PATH` 指定的浏览器或 Playwright Chromium。可用 `npx playwright install chromium` 安装。
- `npm run record:tutorial` 需要 Chrome 和 FFmpeg（libvpx-vp9），占用 `5189` 与 `5190`。录制时只使用临时测试账户，生成 54 秒视频及中文字幕，更新本机的桌面和手机预览图。测试截图与报告不随仓库发布。
- 本地测试可以验证代理握手、TLS、鉴权、调度、流式事件、使用记录和界面交互。外部 ISP 的质量、真实上游权限与计费，以及桌面客户端能否成功接管外部协议，需在实际部署环境验证。
