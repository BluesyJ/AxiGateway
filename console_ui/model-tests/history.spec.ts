import { fixtures } from "../browser-fixtures";
import {
  expect,
  test as base,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const headers = { "X-Playground": "1", Origin: fixtures.models };
const profile = {
  name: "离线历史测试",
  model: "model-a",
  base_url: fixtures.provider + "/v1",
  key: "synthetic-key-a",
  expected_revision: 0,
};
type Summary = { id: string; model: string; title: string };
const shots = resolve("../.cache/model-screenshots");

async function conversations(request: APIRequestContext): Promise<Summary[]> {
  const res = await request.get("/api/local/conversations", { headers });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).items;
}
const test = base.extend<{ modelId: string }>({
  modelId: async ({ request }, use) => {
    const res = await request.post("/api/local/models", {
      headers,
      data: profile,
    });
    expect(res.status()).toBe(201);
    const { id } = await res.json();
    try {
      await use(id);
    } finally {
      for (const row of await conversations(request)) {
        if (row.model === id)
          await request.delete("/api/local/conversations/" + row.id, {
            headers,
          });
      }
      const catalog = await (
        await request.get("/api/local/models", { headers })
      ).json();
      const model = catalog.models.find((row: { id: string }) => row.id === id);
      if (model) {
        const removed = await request.delete("/api/local/models/" + id, {
          headers,
          data: { expected_revision: model.revision },
        });
        expect(removed.ok()).toBeTruthy();
      }
    }
  },
});

async function navigate(page: Page, name: string) {
  await page
    .getByRole("navigation")
    .getByRole("button", { name, exact: true })
    .click();
}
async function enterChat(page: Page, id: string) {
  await page.goto("/");
  await navigate(page, "模型对话");
  await page.getByRole("combobox", { name: "对话模型" }).selectOption(id);
}
async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(text);
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/local/chat"),
  );
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  const result = await response;
  expect(result.ok()).toBeTruthy();
  await expect(page.locator(".pg-message.user").last()).toContainText(text);
  return result.json();
}

test("clear and new start unpersisted drafts; reload restores a readable old revision", async ({
  page,
  request,
  modelId,
}) => {
  await enterChat(page, modelId);
  const rows = async () =>
    (await conversations(request)).filter((row) => row.model === modelId);
  await send(page, "第一段历史");
  await page.getByRole("button", { name: "清空窗口" }).click();
  await expect(page.locator(".pg-message")).toHaveCount(0);
  expect(await rows()).toHaveLength(1);
  await send(page, "第二段历史");
  await expect(page.locator(".pg-message.assistant")).toContainText(
    "收到 1 条消息",
  );
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: resolve(shots, "chat-workbench.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve(shots, "chat-workbench-mobile.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "新建对话" }).click();
  await expect(page.locator(".pg-message")).toHaveCount(0);
  expect(await rows()).toHaveLength(2);
  const reopened = await page.context().newPage();
  await page.close();
  await reopened.goto("/");
  await navigate(reopened, "模型对话");
  const history = reopened.getByRole("region", { name: "历史对话" });
  await history
    .getByRole("button", { name: "第一段历史", exact: true })
    .click();
  const parallel = await reopened.context().newPage();
  await enterChat(parallel, modelId);
  await parallel
    .getByRole("region", { name: "历史对话" })
    .getByRole("button", { name: "第一段历史", exact: true })
    .click();
  await send(reopened, "在重新打开的窗口续聊");
  await expect(reopened.locator(".pg-message.assistant").last()).toContainText(
    "收到 3 条消息",
  );
  const draft = parallel.getByLabel("消息", { exact: true });
  await draft.fill("另一个窗口中尚未发出的草稿");
  const rejected = parallel.waitForResponse((r) =>
    r.url().endsWith("/api/local/chat"),
  );
  await parallel.getByRole("button", { name: "发送消息", exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await parallel.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(parallel.locator(".pg-message.user").last()).toContainText(
    "在重新打开的窗口续聊",
  );
  await expect(draft).toHaveValue("另一个窗口中尚未发出的草稿");
  await parallel.close();
  const revised = await request.put("/api/local/models/" + modelId, {
    headers,
    data: { ...profile, name: "修订后的历史测试", expected_revision: 1 },
  });
  expect(revised.ok()).toBeTruthy();
  await reopened.reload();
  await navigate(reopened, "模型对话");
  await expect(reopened.locator(".pg-message.user")).toHaveText([
    /第一段历史/,
    /在重新打开的窗口续聊/,
  ]);
  await expect(reopened.getByText(/此对话使用的模型配置已变更/)).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: "发送消息", exact: true }),
  ).toBeDisabled();
});

test("individual and batch deletion preserve separate monitoring content", async ({
  page,
  request,
  modelId,
}) => {
  await enterChat(page, modelId);
  const history = page.getByRole("region", { name: "历史对话" });
  await page.getByRole("checkbox", { name: /附到调用记录/ }).check();
  const saved = await send(page, "留存监测正文");
  const consent = page.getByRole("checkbox", { name: /附到调用记录/ });
  await expect(consent).not.toBeChecked();
  for (const title of ["批量删除甲", "批量删除乙"]) {
    await page.getByRole("button", { name: "新建对话" }).click();
    await send(page, title);
  }
  await history
    .getByRole("button", { name: "删除 留存监测正文", exact: true })
    .click();
  const confirm = history.getByRole("group", { name: "确认删除历史对话" });
  await expect(confirm).toContainText(/调用记录.*正文.*保留/);
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(
    history.getByRole("button", { name: "留存监测正文", exact: true }),
  ).toBeVisible();
  await history
    .getByRole("button", { name: "删除 留存监测正文", exact: true })
    .click();
  await confirm.getByRole("button", { name: "确认删除" }).click();
  await expect(
    history.getByRole("button", { name: "留存监测正文", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".pg-message.user")).toContainText("批量删除乙");
  await history.getByRole("button", { name: "管理", exact: true }).click();
  await history.getByRole("checkbox", { name: "选择 批量删除甲" }).check();
  await history.getByRole("checkbox", { name: "选择 批量删除乙" }).check();
  await history.getByRole("button", { name: /删除所选/ }).click();
  await expect(confirm).toContainText("2");
  await confirm.getByRole("button", { name: "确认删除" }).click();
  await expect(page.locator(".pg-message")).toHaveCount(0);
  expect(
    (await conversations(request)).filter((row) => row.model === modelId),
  ).toHaveLength(0);
  const record = await request.get(
    `/api/local/records/${modelId}/${saved.call_id}?content=1`,
    { headers },
  );
  expect(record.ok()).toBeTruthy();
  expect((await record.json()).content.messages).toEqual([
    { role: "user", content: "留存监测正文" },
  ]);
});

test("a pending reply stays with its conversation across navigation", async ({
  page,
  modelId,
}) => {
  await enterChat(page, modelId);
  await send(page, "不能串入的对话");
  await page.getByRole("button", { name: "新建对话" }).click();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/local/chat", async (route) => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.getByLabel("消息", { exact: true }).fill("正在发送的对话");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await expect(page.getByRole("button", { name: "清空窗口" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "新建对话" })).toBeDisabled();
    await expect(page.getByLabel("对话模型")).toBeDisabled();
    const history = page.getByRole("region", { name: "历史对话" });
    await expect(
      history.getByRole("button", { name: "不能串入的对话", exact: true }),
    ).toBeDisabled();
    await expect(
      history.getByRole("button", { name: "删除 不能串入的对话" }),
    ).toBeDisabled();
    await navigate(page, "模型管理");
    await navigate(page, "模型对话");
    await expect(page.getByRole("button", { name: "清空窗口" })).toBeDisabled();
    release();
    await expect(page.locator(".pg-message.user")).toHaveText(
      /正在发送的对话/,
      { timeout: 80000 },
    );
    await history
      .getByRole("button", { name: "不能串入的对话", exact: true })
      .click();
    await expect(page.locator(".pg-message.user")).toHaveText(/不能串入的对话/);
    await expect(page.locator(".pg-message.assistant")).toHaveCount(1);
  } finally {
    release();
  }
});

test("browser-local midnight groups history; both panels remain usable on narrow screens", async ({
  page,
  request,
  modelId,
}) => {
  // The server has assigned real IDs. Adjust only the list timestamps to straddle midnight in Shanghai.
  const dates = [
    "2026-11-04T16:05:00Z",
    "2026-11-04T15:55:00Z",
    "2026-10-30T12:00:00Z",
  ];
  const timestamps = new Map<string, string>();
  for (const date of dates) {
    const row = await request.post("/api/local/conversations", {
      headers,
      data: { model: modelId, revision: 1 },
    });
    expect(row.status()).toBe(201);
    timestamps.set((await row.json()).id, date);
  }
  await page.clock.setFixedTime(new Date("2026-11-04T16:10:00Z"));
  await page.route("**/api/local/conversations", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const row of data.items)
      row.updated_at = timestamps.get(row.id) ?? row.updated_at;
    await route.fulfill({ response, json: data });
  });
  await enterChat(page, modelId);
  const history = page.getByRole("region", { name: "历史对话" });
  for (const date of ["今天", "昨天", "2026年10月30日"]) {
    await expect(
      history
        .getByRole("group", { name: date })
        .getByRole("button", { name: "新对话", exact: true }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const toggleHistory = page.getByRole("button", { name: "历史", exact: true });
  const toggleConfig = page.getByRole("button", { name: "配置", exact: true });
  await toggleHistory.click();
  await toggleConfig.click();
  await expect(history).toBeHidden();
  await expect(page.getByRole("combobox", { name: "对话模型" })).toBeHidden();
  await page.getByLabel("消息", { exact: true }).fill("窄屏对话草稿");
  await toggleConfig.click();
  await expect(page.getByLabel("对话模型")).toBeVisible();
  await toggleHistory.click();
  await expect(history).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
