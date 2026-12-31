# 测试与 DSH 升级检查

日常运行 `npm run typecheck`、`npm test` 和 `npm run build`。离线测试使用项目依赖，验证核心业务风险，无需安装 DSH。类型检查只覆盖项目实际引用的类型，不能证明新版宿主运行时兼容。

## npm 发布预演

在仓库根目录运行以下命令。需要已安装的项目依赖、可用的 `tar` 命令和 npm 官方注册表连接。

```sh
npm run bundle
npm run release:dry-run
```

`bundle` 生成 `bundles/dsh-briefroom-<版本号>.tgz`，供离线安装和 npm 发布共用。根项目保留 `private: true`。只有发布包移除该字段，并根据构建实际使用的依赖生成 `THIRD_PARTY_NOTICES.txt`。

预演会重新构建并逐文件核对已有安装包，检查 npm 上的同名版本和标签，再执行 `npm publish --dry-run`。若包已过期，重新打包后再预演。**`npm run release:publish` 会实际提交发布**，使用相同的校验流程。

## 升级 DSH 时

在仓库根目录依次传入目标路径、预期版本号和可选的 `playwright-core` 包目录。路径指向 Windows Desktop 安装目录或 npm 安装的 DSH CLI 入口。CLI 使用当前 Node，请先确认它满足目标版本的要求。

```powershell
npm run test:upstream -- "D:/Apps/DeepSeek Harness" 0.4.0-rc.2
npm run test:upstream -- "D:/cli/node_modules/@deepseek-ai/dsh/lib/bin.js" 0.4.0-rc.1 "D:/tools/node_modules/playwright-core"
```

只传入可信的本地安装。脚本核对目标自身的 `--version`，不会回退到全局命令或项目锁定的 DSH 版本。需要验证阅读页时，第三个参数指向已有的 Playwright 安装，并确保它能启动配套 Chromium。省略时，输出会单独标明阅读页未检查。

脚本构建当前插件，在 `.dev-home/upstream-*` 中新建独立的 `DSH_HOME` 和工作区，用目标 DSH 离线注册插件并启动本地 Web。模型与取页服务由本机固定响应替代，使用测试密钥。退出时清理本次临时目录。无需登录、个人数据或真实采编。

| 检查 | 通过依据 |
| --- | --- |
| 宿主加载与存储 | Web API 可读，重启后仍能找到原刊物和对应回答。可选浏览器检查确认阅读页显示该回答 |
| 取页与交稿 | 真实 `web_fetch` 产生本期来源证据，`briefroom_publish` 成功，刊物引用本期网址 |
| 会话投递与结束 | 主编完成采编，独立追问会话针对指定刊物和报道返回本轮专属回答 |
| 定时提醒与首步 | 通过原生「立即运行」识别绑定任务，观察到一次采编首步、一份定时刊物及对应投递回执。未验证按墙钟到点唤醒 |

退出码 `0` 表示所选检查通过，`2` 表示目标或前置环境未就绪，`1` 表示运行中检查失败。遇到失败时保留目标路径、实际版本和首个失败环节。后续未执行部分仍未验证。先用相同命令换回已知可用的宿主比对，再区分环境、固定响应协议、插件或宿主变化。不要把单次失败直接判为 DSH 不兼容。
