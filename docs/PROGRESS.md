# P7 模型与 Key 管理 · 流式中断用量

2026-12-04，基线 `main@b740914`。本轮验证 LiteLLM 中断回调能否给出部分用量，以及工作台是否应将客户端断开独立计数。验收通过后提交 PR，失败仅修复影响项。预算为一轮实施、一次复核、最多四个新增用例、两个工作日。

## 交付

- 复用 LiteLLM 1.106.5 和 P2 的可信断开标记。工作台将客户端断开从成功、失败、未知中单列，列表、详情、筛选、按模型及总体统计使用同一口径。历史事件直接可读。实现位于 `axi_gateway/playground/monitor_queries.py`。[上游实现](https://github.com/BerriAI/litellm/pull/33736)
- 对话和调用记录直接显示 token 数，估算值标“约”，缺失值显示“—”。详情保留用量来源、框架回调结果和库中已有的费用估算、币种及价目版本。页面位于 `console_ui/src/monitor.tsx`、`model-chat.tsx` 和工作台样式。
- 本机真 TCP、假上游样本生成两条调用，正常完成一条，客户端断开一条。后者记录估算输入 10、输出 9、总计 19 token，费用未知。浏览器回归生成的截图使用独立合成样本。

## 验证

`tests_p1/run_contracts.py` 保留原 16 个场景，新增断开后确实取得部分输出的断言。`tests_p7/test_monitor.py` 核对计数、关联去重、NULL 和既有费用精度。`console_ui/model-tests/monitor.spec.ts` 检查列表、详情与筛选。最终提交的 Windows CI 与截图随 PR 发布。

不做二次分词、费用重算、Playground 传输协议切换或真实调用。本轮沿用 D02/D03，对账继续只纳入 reported。前次轻量工作台已随 [PR #4](https://github.com/BluesyJ/AxiGateway/pull/4) 合入。
