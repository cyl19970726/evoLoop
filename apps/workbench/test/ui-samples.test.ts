// The component sample page (/ui) renders every section on fake data, inside the data-ui isolation scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import UiSamplesPage from "../src/app/ui-samples/UiSamplesPage.tsx";
import { sampleAgents, sampleTasks } from "../src/shared/fixtures/index.ts";
import { iconNames } from "@evoloop/ui";

test("the sample page renders all sections inside the data-ui scope", () => {
  const markup = renderToStaticMarkup(createElement(UiSamplesPage));
  assert.match(markup, /^<div data-ui=""/);
  for (const title of ["按钮与输入", "状态", "空、加载、失败与未知", "列表、折叠与页签", "头像与标志"]) assert.ok(markup.includes(`>${title}<`), title);
  for (const task of sampleTasks) assert.ok(markup.includes(task.title), task.title);
  for (const row of ["文字链接", "可选中的行", "页签条", "复选与单选", "确认弹窗"]) assert.ok(markup.includes(`>${row}<`), row);
  assert.match(markup, /role="checkbox"/);
  assert.match(markup, /role="radiogroup"/);
  assert.match(markup, /数目待核对/);
  assert.ok(markup.includes("返回工作台"));
});

test("the sample page shows every graphic component of the visual language, each figure with words for a screen reader", () => {
  const markup = renderToStaticMarkup(createElement(UiSamplesPage));
  for (const title of ["图标", "标签与图标块", "数量", "进度与时间"]) assert.ok(markup.includes(`>${title}<`), title);
  for (const figure of ["ring", "meter", "day-bars", "stacked-bar", "unit-grid", "steps", "time-axis", "timeline", "waypoints"]) assert.ok(markup.includes(`data-figure="${figure}"`), figure);
  for (const name of iconNames) assert.ok(markup.includes(`data-icon="${name}"`), `icon ${name}`);
  // Identity: square for the system layer, a dashed seat where nothing is configured, a dot for each of the three states.
  assert.match(markup, /data-shape="square"/);
  assert.match(markup, /role="img" aria-label="复盘，未配置"/);
  for (const presence of ["running", "waiting", "idle"]) assert.ok(markup.includes(`data-presence="${presence}"`), presence);
  assert.match(markup, /data-tone="overdue"/);
  // No figure without a name: every role="img" carries a non-empty label.
  const images = [...markup.matchAll(/<(?:span|div|svg)[^>]*role="img"[^>]*>/g)].map(match => match[0]);
  assert.ok(images.length > 30, `${images.length} figures`);
  for (const image of images) assert.match(image, /aria-label="[^"]+"/, image);
});

test("fake agents point at known roles and every task owner exists", () => {
  const ids = new Set(sampleAgents.map(agent => agent.id));
  for (const task of sampleTasks) if (task.ownerId) assert.ok(ids.has(task.ownerId), `${task.title} owner`);
});
