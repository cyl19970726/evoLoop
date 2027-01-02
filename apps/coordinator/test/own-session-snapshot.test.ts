// A look-only own Session keeps its rule when the own Session records cannot be read for a while. No database: the records come
// from a stand-in pool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_SERVICE_INSTRUCTIONS, LOOK_ONLY_INSTRUCTIONS, OwnSessionSnapshot, SERVICE_INSTRUCTIONS, TALK_INSTRUCTIONS } from "../src/own-sessions/snapshot.js";
import { PULL_REQUEST_FORMAT } from "../src/own-sessions/pull-request-words.js";

const projectId = "project-1", at = new Date().toISOString();
const row = (id: string, sessionId: string, mode: string) => ({ project_id: projectId, own_session_id: id, seat_id: `seat-${id}`, session_id: sessionId,
  role_id: "role-1", title: "t", mode, repository_id: null, cwd: `/tmp/own-${id}`, model: "gpt-6-sol", runtime_provider: "codex", state: "open",
  prepared: true, owner_actor_id: "owner", attempts: 0, version: 1, created_at: at, last_at: at, removing: false });

test("what a Session is told stays when a read of the records fails; a team seat gets none", async () => {
  const state = { fail: false, rows: [row("look", "session-look", "look"), { ...row("free", "session-free", "branch_new"), repository_id: "app", repository_name: "示例", repository_path: "/tmp/app" }] };
  const snapshot = new OwnSessionSnapshot({ query: async () => {
    if (state.fail) throw new Error("connection refused");
    return { rows: state.rows };
  } } as unknown as ConstructorParameters<typeof OwnSessionSnapshot>[0]);
  await snapshot.refresh();
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS);
  assert.equal(snapshot.instructionsOf(projectId, "session-free"), SERVICE_INSTRUCTIONS);
  assert.equal(snapshot.instructionsOf(projectId, "session-team"), null);
  assert.equal(snapshot.instructionsOf("project-2", "session-look"), null, "the same Session ID in another project is another Session");

  state.fail = true;
  await assert.rejects(snapshot.refresh());
  assert.deepEqual(snapshot.records(), [], "the last read no longer stands for anything");
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS, "the rule is not lost with the read");
  assert.equal(snapshot.instructionsOf(projectId, "session-free"), SERVICE_INSTRUCTIONS);
  assert.equal(snapshot.instructionsOf(projectId, "session-team"), null);
  assert.deepEqual(snapshot.directories(), ["/tmp/own-look", "/tmp/own-free"], "nor that these directories are only their opener's to read");

  // A Session that has ended is no longer read, and is still what it was.
  state.fail = false; state.rows = [];
  await snapshot.refresh();
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS);
});

test("a Session that writes in a repository is told how to run and stop a service, and where somebody tries the pull requests what one has to say, after that", async () => {
  const state: { tried: string[] | null } = { tried: [] }, inRepository = { repository_id: "app", repository_name: "示例", repository_path: "/tmp/app" };
  const rows = [row("look", "session-look", "look"), row("free", "session-free", "branch_new"), row("talk", "session-talk", "talk")].map(value => value.mode === "talk" ? value : { ...value, ...inRepository });
  const snapshot = new OwnSessionSnapshot({ query: async () => ({ rows }) } as unknown as ConstructorParameters<typeof OwnSessionSnapshot>[0],
    async () => { if (!state.tried) throw new Error("configuration unreadable"); return state.tried; });
  const told = () => ["session-look", "session-free", "session-talk"].map(id => snapshot.instructionsOf(projectId, id));
  await snapshot.refresh();
  assert.deepEqual(told(), [LOOK_ONLY_INSTRUCTIONS, SERVICE_INSTRUCTIONS, TALK_INSTRUCTIONS], "nobody named");
  state.tried = ["project-2"]; await snapshot.refresh();
  assert.deepEqual(told(), [LOOK_ONLY_INSTRUCTIONS, SERVICE_INSTRUCTIONS, TALK_INSTRUCTIONS], "another project");
  state.tried = [projectId]; await snapshot.refresh();
  assert.deepEqual(told(), [LOOK_ONLY_INSTRUCTIONS, `${SERVICE_INSTRUCTIONS}\n\n${PULL_REQUEST_FORMAT}`, TALK_INSTRUCTIONS]);
  state.tried = null; await snapshot.refresh();
  assert.deepEqual(told(), [LOOK_ONLY_INSTRUCTIONS, `${SERVICE_INSTRUCTIONS}\n\n${PULL_REQUEST_FORMAT}`, TALK_INSTRUCTIONS], "a configuration unreadable for a moment takes nothing away");
  state.tried = []; await snapshot.refresh();
  assert.deepEqual(told(), [LOOK_ONLY_INSTRUCTIONS, SERVICE_INSTRUCTIONS, TALK_INSTRUCTIONS]);
  // A service put in the background ends with its command, and one stopped by its name takes those of others with it.
  for (const words of ["不要放到后台", "自己用 curl 请求一次地址，拿到页面了再说开好了", "不用 open 开浏览器：页面他在预览里看，他说要在浏览器里开才开", "按端口找到进程号", "不用 pkill、killall", "他让你跑的命令里有按名字停的，先告诉他会连别的一起停，问过他再跑", "先把它开起来，再说做好了", "不要给本机文件的链接", "有 `request_user_input` 就用它问，给两到四个选项", "没等到回答就停在这里，不要自己猜", "那是加上去的，不是换掉原来的", "他说了不做、先停、换成别的，才照他说的停或换", "不要跟别的命令接在一条里，后面也不要接 `| tail`", "几样检查之间用 `&&` 接着跑可以。他给了原样命令的，照他的跑"]) assert.ok(SERVICE_INSTRUCTIONS.includes(words), words);
});

test("every own Session is told to ask with the tool that asks; one that is not only looking, to run the command it was given", async () => {
  const state = { fail: false }, inRepository = { repository_id: "app", repository_name: "示例", repository_path: "/tmp/app" };
  const rows = [{ ...row("look", "session-look", "look"), ...inRepository }, row("talk", "session-talk", "talk"), { ...row("talk2", "session-talk-claude", "talk"), runtime_provider: "claude" },
    { ...row("free", "session-free", "branch_new"), ...inRepository }, { ...row("one", "session-claude", "branch_new"), ...inRepository, runtime_provider: "claude" }];
  const snapshot = new OwnSessionSnapshot({ query: async () => { if (state.fail) throw new Error("connection refused"); return { rows }; } } as unknown as ConstructorParameters<typeof OwnSessionSnapshot>[0]);
  const told = (id: string) => snapshot.instructionsOf(projectId, id) ?? "", asks = "有 `request_user_input` 就用它问，给两到四个选项", renames = "他让你给这个会话改名字，左边列表里的名字会照他的话换", asGiven = "他让你跑一条原样的命令，或者说了用什么命令做，就照着跑，改文件的也一样；这一条比默认说明里“改文件要用补丁工具”优先。不跑的，用平常话说为什么，不提工具名。";
  await snapshot.refresh();
  for (const id of ["session-look", "session-talk", "session-talk-claude", "session-free", "session-claude"]) for (const words of [asks, "别用 `request_user_input_async`", renames, "那是加上去的，不是换掉原来的"]) assert.equal(told(id).split(words).length, 2, `${id} is told once`);
  // The tool for a list of steps is Codex's, and a list is of use where something is done.
  assert.deepEqual(["session-look", "session-talk", "session-talk-claude", "session-free", "session-claude"].filter(id => told(id).split("动手前先用 `update_plan` 工具列出步骤").length === 2), ["session-talk", "session-free"]);
  for (const id of ["session-talk", "session-talk-claude", "session-free", "session-claude"]) assert.equal(told(id).split(asGiven).length, 2, `${id} is told once`);
  assert.ok(told("session-look").startsWith("这个会话只看代码：不要改任何文件，也不要提交。") && !told("session-look").includes(asGiven), "a command that changes files would be one it is given too");
  // One that only talks has no repository: nothing of servers or of pull requests.
  assert.ok(!/服务|PR/.test(told("session-talk")), told("session-talk"));
  state.fail = true; await assert.rejects(snapshot.refresh());
  assert.equal(told("session-talk"), TALK_INSTRUCTIONS, "nor is this lost with a read that failed");
  assert.equal(snapshot.instructionsOf(projectId, "session-team"), null, "a team seat's Session is told none of it");
});

test("one on Claude is told to start a service apart from the command: what that engine keeps in its own background ends with the Turn", async () => {
  const state = { fail: false }, inRepository = { repository_id: "app", repository_name: "示例", repository_path: "/tmp/app", runtime_provider: "claude" };
  const rows = [{ ...row("one", "session-claude", "branch_new"), ...inRepository }, { ...row("look", "session-look", "look"), ...inRepository }];
  const snapshot = new OwnSessionSnapshot({ query: async () => { if (state.fail) throw new Error("connection refused"); return { rows }; } } as unknown as ConstructorParameters<typeof OwnSessionSnapshot>[0], async () => [projectId]);
  await snapshot.refresh();
  assert.equal(snapshot.instructionsOf(projectId, "session-claude"), `${CLAUDE_SERVICE_INSTRUCTIONS}\n\n${PULL_REQUEST_FORMAT}`);
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS);
  state.fail = true; await assert.rejects(snapshot.refresh());
  assert.equal(snapshot.instructionsOf(projectId, "session-claude"), `${CLAUDE_SERVICE_INSTRUCTIONS}\n\n${PULL_REQUEST_FORMAT}`, "nor is it taken for one of the other engine while the records cannot be read");
  assert.ok(CLAUDE_SERVICE_INSTRUCTIONS.includes("nohup") && CLAUDE_SERVICE_INSTRUCTIONS.includes("run_in_background"));
  assert.ok(!CLAUDE_SERVICE_INSTRUCTIONS.includes("不要放到后台"), "true of the other engine only");
  // Everything else is the same for both, but for the last line: the list of steps has a tool of the other engine's.
  assert.deepEqual(CLAUDE_SERVICE_INSTRUCTIONS.split("\n").slice(1), SERVICE_INSTRUCTIONS.split("\n").slice(1, -1));
  assert.ok(SERVICE_INSTRUCTIONS.split("\n").at(-1)!.includes("`update_plan`"));
  const [ours, theirs] = [CLAUDE_SERVICE_INSTRUCTIONS, SERVICE_INSTRUCTIONS].map(text => text.split("\n")[0]!.split("开好以后自己用 curl 请求一次地址"));
  assert.ok(ours![1]); assert.equal(ours![1], theirs![1]); assert.notEqual(ours![0], theirs![0]);
});
