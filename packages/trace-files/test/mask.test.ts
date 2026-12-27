import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { COVER, IMAGE, mask } from "../src/index.ts";
import { UNSHOWN, coverTogether, knownIn, maskAfter, maskValue, type Masked } from "../src/mask.ts";
import { partsOf } from "../src/rows.ts";
import { alphabets, leaked, random } from "./records.ts";

const issued = (): Record<string, string> => ({
  anthropic: `sk-ant-api03-${random("base64url", 60)}`, openai: `sk-proj-${random("base62", 40)}`, github: `ghp_${random("base62", 36)}`, fineGrained: `github_pat_${random("base62", 22)}_${random("base62", 50)}`,
  gitlab: `glpat-${random("base64url", 20)}`, slack: `xoxb-1234567890-${random("base62", 24)}`, aws: `AKIA${random("base32", 16)}`, google: `AIza${random("base64url", 35)}`,
  stripe: `sk_live_${random("base62", 24)}`, npm: `npm_${random("base62", 36)}`, jwt: `eyJ${random("base64url", 30)}.eyJ${random("base64url", 60)}.${random("base64url", 43)}`, bot: `123456789:${random("base64url", 35)}`,
});

test("keys of the shapes providers issue are covered wherever they stand", () => {
  for (const [name, secret] of Object.entries(issued())) for (const wrap of [(s: string) => s, (s: string) => `先看这个 ${s} 再说`, (s: string) => `x=${s}&y=1`, (s: string) => JSON.stringify({ a: JSON.stringify({ b: s }) }), (s: string) => `（${s}）`, (s: string) => `\`${s}\``])
    assert.equal(leaked(secret, mask(wrap(secret))), false, name);
  assert.equal(mask(`用 sk-proj-${random("base62", 40)}-and-plain-words-that-go-on-for-a-long-while-after 登录`), `用 ${COVER} 登录`, "an issued key goes to its end, also where the end reads like words");
});

test("a hook address is covered however short its key, and a telling name or the start of an issued key inside a random string does not split it", () => {
  for (const start of ["https://hooks.slack.com/services/", "https://open.feishu.cn/open-apis/bot/v2/hook/", "https://discord.com/api/webhooks/"]) assert.equal(mask(`发到 ${start}short-one7 就行`).includes("short-one7"), false, start);
  for (const inside of ["pwd/", "pwd+", "eyJ", "_eyJ", "_hf_", "+sk-"]) for (let i = 0; i < 20; i++) { const made = `${random("base62", 9)}${inside}${random("base62", 36)}`; assert.equal(leaked(made, mask(`x ${made} y`)), false, inside); }
});

test("a private key is covered whole, also when its end is missing or its lines are pasted without a header", () => {
  const lines = Array.from({ length: 6 }, () => random("base64", 64)), last = random("base64", 18), body = [...lines, last].join("\n");
  for (const text of [`-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n后面`, `-----BEGIN PRIVATE KEY-----\n${body}`, `贴在这：\n${body}\n完`]) {
    const shown = mask(text); for (const line of [...lines, last]) assert.equal(leaked(line, shown), false);
  }
  assert.match(mask(`-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----\n后面`), /后面$/);
});

test("what follows a telling name is covered however plain it looks", () => {
  const plain = "hunter22x";
  for (const text of [`token: ${plain}`, `password=${plain}`, `API_KEY="${plain}"`, `"clientSecret": "${plain}"`, `{\\"password\\":\\"${plain}\\"}`, `{\\\\\\"cookie\\\\\\":\\\\\\"${plain}\\\\\\"}`, `--token ${plain}`, `--password=${plain} next`, `密码：${plain}`, `密码是${plain}，记一下`,
    `口令 ${plain}`, `令牌（开发机）：${plain}`, `**密钥**：${plain}`, `Authorization: Bearer ${plain}`, `-H "Cookie: sid=${plain}; other=1"`, `X-Api-Key: ${plain}`, `https://x.test/a?access_token=${plain}&b=1`, `https://bob:${plain}@db.test/a`, `postgres://bob:p@${plain}@db.test/a`,
    `curl -u bob:${plain} https://x.test`, `sshpass -p ${plain} ssh x`, `{"name":"DEPLOY_TOKEN","value":"${plain}"}`, `<password>${plain}</password>`, `password is ${plain}`, `\u001b[33mtoken\u001b[0m: ${plain}`, `token%3D${plain}`, `&quot;token&quot;:&quot;${plain}&quot;`, `password: """${plain}"""`,
    `secrets: ["${plain}", "other"]`, `credentials: {"user": "bob", "pass": "${plain}"}`, `验证码 ${plain}`])
    assert.equal(leaked(plain, mask(text)), false, text);
  assert.equal(mask('"password": "correct horse battery staple", "user": "bob"'), `"password": "${COVER}", "user": "bob"`, "a value with spaces goes whole");
  assert.equal(mask('password: "a\\"b\\"c d", x'), `password: "${COVER}", x`, "an escaped quote does not end it");
  assert.equal(mask("口令：芝麻开门。然后进去"), `口令：${COVER}。然后进去`);
});

test("a short password is covered by what stands beside it: a word, an account, a head above, a command around", () => {
  const plain = "hunter22x", mail = "bob@example.com";
  for (const text of [`密码是 246813`, `密码是246813，你登一下`, `密码就是 opensesame`, `密码改成了 ${plain} 你试下`, `密码为${plain}`, `解锁码 246813`, `兑换码 ABCD-EFGH-JKLM-NPQR`, `登录口令 246813`, `密码（办公室）\n${plain}\n`, `password\n${plain}`, `password 246813`, `password is ${plain}`, `# password for box ${plain}`, `PIN: 246813`,
    `${mail}\npass: ${plain}`, `${mail} / pw: ${plain} | 已付`, `${mail}pass:${plain}`, `${mail} ${plain}`, `${mail} / ${plain}  / 名字`, `${mail}\n${plain}</text>`, `${mail}----${plain}----x`, `${mail}|${plain}`, `${mail}:${plain}`, `a@b.example c@d.example ${plain}`, `账号/密码：bob / ${plain}`, `user: bob pass: ${plain}`,
    `SMTP_PASS=${plain}`, `GH_PAT=${plain}`, `htpasswd -b f admin ${plain}`, `echo '${plain}' | sudo -S ls`, `echo ${plain} | gh auth login --with-token`, `security add-generic-password -a x -s y -w ${plain}`, `send "${plain}\\r"`, `password: >-\n  ${plain}\nhost: x`,
    `| 项 | 值 |\n| --- | --- |\n| 密码 | ${plain} |`, `| 账号 | 密码 | 备注 |\n| --- | --- | --- |\n| bob | ${plain} | 旧 |\n| amy | 246813 | 新 |`, `user,password\nbob,${plain}\namy,"246813"`, `["authorization","${plain}"]`,
    `<邮箱> ${plain}`, `[email] ${plain}`, `<bob@example.com> ${plain}`, `Bob…@example.com ${plain}`, `Bob***@example.com ${plain}`, `${mail}\n12\t${plain}`, `{"out":"${mail}\\n${plain}\\nok"}`, `{"out":"密码\\n${plain}\\nok"}`, `- name: DB_PASSWORD\n  value: ${plain}`, `密 码：${plain}`, `密碼：${plain}`, `${plain} 是密码`, `账密：admin/${plain}`,
    `credentials: admin / ${plain}`, `use ${plain} as the password`, `docker login -u bob -p ${plain}`, `requirepass ${plain}`, `page.fill("#password", "${plain}")`, `process.env.PASS || "${plain}"`, `パスワード：${plain}`, `Contraseña: ${plain}`, `Your code is 246813`, `246813 is your verification code`])
    assert.doesNotMatch(mask(text), /hunter22x|246813|opensesame|EFGH/, text);
  assert.equal(mask(`| 账号 | 密码 |\n| --- | --- |\n| bob | ${plain} |\n\n后面 | 别的`), `| 账号 | 密码 |\n| --- | --- |\n| bob | ${COVER} |\n\n后面 | 别的`, "the rest of a table stays");
  assert.doesNotMatch(maskValue([["authorization", plain], ["accept", "json"]]), /hunter22x/);
});

test("each way of writing a password that once got through, with values of each make", () => {
  const mail = "bob@example.com", ways: Record<string, (value: string) => string> = {
    "密码是": v => `登录密码是${v}，你试一下`, "address, next line pass:": v => `${mail}\npass: ${v}\n`, "address / pass:": v => `${mail} / pass: ${v} / 已付`, "address pass:": v => `${mail} pass: ${v}`, "address glued to pass:": v => `${mail}pass:${v}`,
    "address / pw:": v => `email: ${mail} / pw: ${v} | 旧的`, "name / pass:": v => `小王 / pass:${v}`, "address, blank": v => `账号 ${mail} ${v} 已开`, "address, next line": v => `${mail}\n${v}\n下一个`, "address / value /": v => `${mail} / ${v}  / 小王`,
    "address left out": v => `<邮箱> ${v}`, "address left out / value /": v => `<邮箱> / ${v}  / 小王`, "address half left out": v => `Bob…@example.com ${v}`, "line number between": v => `${mail}\n128\t${v}\n129\t下一个`,
  };
  const values = ["730518", "Kit@5207", "@marlow.52Ond", "@marlow52.ond", "Harborway2071", "r4nkle!ox", "delta.QRS204", "LANTERNHARBORQX42", "Lanterns_38"];
  for (const [way, write] of Object.entries(ways)) for (const value of values) {
    const shown = mask(write(value)); assert.equal(shown, write(COVER), `${way}: ${value}`);
  }
});

/** Made up at run time from these letters only. */
const drawnFrom = (letters: string, length: number): string => [...random("base36", 600)].filter(letter => letters.includes(letter)).join("").slice(0, length);

test("near a place where a password is spoken of, whatever could be a value is covered, however it is put", () => {
  // Made up at run time: digits, letters with digits, letters with a sign, letters alone.
  const values = [drawnFrom("0123456789", 6), `${drawnFrom("abcdefghjkmnpq", 5)}${drawnFrom("23456789", 3)}`, `${drawnFrom("abcdefghjkmnpq", 6)}!`, drawnFrom("abcdefghjkmnpq", 9)];
  for (const value of values) for (const text of [`登录密码多少？\n${value}`, `what is the login code?\n\n\n${value}\n`, `${value}\n上面这个是口令`, `问：验证码\n好的\n> ${value}`, `credentials below\n\n1. "${value}"`, `password?\\n${value}\\nthanks`, `amy@example.com\n${value}`, `要登录密码\n答：${value}`, `cat password.txt\n     1\t${value}`, `# passwords\nserver: ${value}`, `账号 amy 密 新的\n${value}`, `通行码在这\n${value}`, `锁屏的\n${value}`]) assert.doesNotMatch(mask(text), new RegExp(value.replace(/\W/g, "\\$&")), text.replace(value, "X"));
  const [digits, both] = values as [string, string];
  for (const text of [`密码换过了，现在大概是 ${both} 那个`, `the pin, I think, went to ${digits} after that`, `amy@example.com 那边 ${both} 能进`, `密码见下\n先试 ${both}\n再试 ${digits}`, `口令分两截 ${digits.slice(0, 3)} ${digits.slice(3)} 连着写`]) assert.ok(!mask(text).includes(both) && !mask(text).includes(digits) && !mask(text).includes(`${digits.slice(0, 3)} `), text.replace(both, "X").replace(digits, "X"));
  for (const value of ["$abcdKxyz7", "88.2133.74"]) assert.ok(!mask(`口令大概是那个 ${value} 吧`).includes(value), value);
  const fours = [0, 1, 2, 3].map(() => drawnFrom("abcdefghjkmnpq", 4)).join(" "); assert.equal(mask(`应用密码\n${fours}`), `应用密码\n${COVER}`); for (const text of [`app password: ${fours}`, `应用密码：${fours}`]) for (const four of fours.split(" ")) assert.ok(!mask(text).includes(four), text.replace(four, "X")); assert.equal(mask(`口令是那个 ${digits}d 吧`), `口令是那个 ${COVER} 吧`);
  // Out of reach: the third line after a password, the second after an address.
  assert.equal(mask(`密码\n甲\n乙\n${digits}`), `密码\n甲\n乙\n${digits}`); assert.equal(mask(`amy@example.com\n甲\n${digits}`), `amy@example.com\n甲\n${digits}`); assert.equal(mask(`${digits}\namy@example.com`), `${digits}\namy@example.com`);
  // What says by itself what it is stays, also here.
  const ordinary = "密码说明 2026-12-20 07:13 src/login.ts:42 v2.10.3 30s 1,024 /etc/hosts https://x.test/a #1049 sha256 --dry-run ${DB_PASSWORD}\n下一行\nstring"; assert.equal(mask(ordinary), ordinary);
  assert.equal(mask("登录那天 2026-12-20T07:13:00.123Z 改了密码"), "登录那天 2026-12-20T07:13:00.123Z 改了密码");
  // Alone on a line, whatever it looks like: a name with a dot, numbers with dots, a word with a number behind it, wide letters. Only these few stay.
  for (const line of ["river2041.js", "88.2133.74", "$abcdKxyz7", "芝麻开门77", "Ｋｘ７ａ", "30s", "#104988", "login/later/k7"]) assert.equal(mask(`密码\n${line}`), `密码\n${COVER}`, line);
  for (const line of ["2026-12-20", "07:13", "/etc/hosts", "src/login.ts", "https://x.test/a", "${DB_PASSWORD}", "none", "第12条", "好的", "```ts"]) assert.equal(mask(`密码\n${line}`), `密码\n${line}`);
  const commit = `${drawnFrom("23456789", 4)}${drawnFrom("abcdef", 3)}${drawnFrom("0123456789abcdef", 33)}`; assert.equal(mask(`提交 ${commit} 动了密码页`), `提交 ${commit.slice(0, 7)}${COVER} 动了密码页`);
  assert.equal(mask(`密码\n---\n***\n===\n${digits}`), `密码\n---\n***\n===\n${COVER}`); assert.equal(mask(`密码\\n甲\\n乙\\n${digits}`), `密码\\n甲\\n乙\\n${digits}`);
  // Of a link, only what is asked with.
  assert.equal(mask(`验证码点 https://x.test/verify?code=${digits}&from=mail`), `验证码点 https://x.test/verify?code=${COVER}&from=mail`); assert.equal(mask(`验证码\nhttps://x.test/verify2?code=${digits}`), `验证码\nhttps://x.test/verify2?code=${COVER}`);
  // In what a tool was given, too, and from there everywhere when it looks like nothing else.
  const strong = `Kd${drawnFrom("abcdefghjkmnpq", 4)}!${drawnFrom("23456789", 3)}`, input = { note: `登录密码\n改成\n${strong}`, more: { list: ["甲", `照 ${strong} 试`] } }, rows = [{ type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Send", input }] } }];
  assert.doesNotMatch(maskValue(input, knownIn(rows)), new RegExp(strong));
  // A field's name goes on telling what is typed into it; what else is in the name is covered.
  for (const field of ["#password", "newPassword2", "登录密码框", "input[name=passwd]", "password"]) for (const value of values) assert.doesNotMatch(coverTogether([{ text: maskValue({ selector: field, text: value }) }])[0]!, new RegExp(value.replace(/\W/g, "\\$&")), field);
  assert.equal(mask("要填口令的有两格\nnewPassword2"), `要填口令的有两格\n${COVER}Password${COVER}`); assert.doesNotMatch(mask("密码\nPassword!2024"), /2024/); assert.equal(maskValue({ selector: "#password" }), "selector：#password");
});

test("below an account, a value alone on its line is covered; what stands in a sentence there is not, nor what is above", () => {
  const both = `${drawnFrom("abcdefghjkmnpq", 5)}${drawnFrom("23456789", 3)}`, digits = drawnFrom("0123456789", 6), word = drawnFrom("abcdefghjkmnpq", 9);
  for (const value of [both, digits, word]) for (const named of ["账号：甲", "帐号 amy", "用户名是 amy", "username: amy", "user name amy", "the account is amy"]) for (const between of ["\n", "\n\n\n", "\n后台的\n"]) assert.ok(!mask(`${named}${between}${value}`).includes(value), `${named}${between}X`);
  for (const text of [`账号：甲\n先用 ${both} 顶着`, `${both}\n账号：甲`, `账号：甲\n乙\n丙\n${both}`, `the accountant came\n${both}`]) assert.equal(mask(text), text);
  const across = (...texts: string[]) => coverTogether(texts.map(text => ({ text: mask(text) }))).map(String);
  assert.deepEqual(across("账号：甲\n后台登录用", both), ["账号：甲\n后台登录用", COVER]); assert.deepEqual(across("账号：甲", `先用 ${both} 顶着`), ["账号：甲", `先用 ${both} 顶着`]); assert.deepEqual(across(both, "上面是账号"), [both, "上面是账号"]);
});

test("each rule holds by itself, with no word of a password near", () => {
  const plain = "hunter22x", rows = [1, 2, 3, 4].map(n => `| ${n}a | x |`).join("\n");
  for (const text of [`["authorization", "${plain}"]`, `token: >-\n  甲\n  ${plain}\n完`, `| 名 | token |\n| --- | --- |\n| a | ${plain} |`, `| token | ${plain} |`, `| 甲 | 密码 |\n| --- | --- |\n${rows}\n| 5a | ${plain} |\n| 6a | 246813 |`, `"| 甲 | token |\\n| --- | --- |\\n| 1a | ${plain} |\\n"`]) { const out = mask(text); assert.doesNotMatch(out, /hunter22x|246813/, text); }
  // A table is over when a line has another number of cells; a mark behind the value is not part of it.
  assert.match(mask(`| 甲 | 密码 |\n| --- | --- |\n${rows}\n说完了\n| 7a | 246813 | 份 |`), /246813/); assert.equal(mask(`${plain}</b> 是密码`), `${COVER}</b> 是密码`);
  assert.match(mask(`| 甲 | 密码 |\n| --- | --- |\n${rows}\n| 5a | src/login2.ts |`), /src\/login2\.ts/);
  // A key over several lines, whose last line is too short to tell; numbers and paths broken by a line end stay.
  const long = random("base62", 128), tail = "Z9"; assert.equal(mask(`甲\n${long.slice(0, 64)}\n${long.slice(64)}\n${tail}\n完`), `甲\n${COVER}\n${COVER}\n${COVER}\n完`);
  for (const text of ["看 aaaaaaaa-0000-4000-8000-\n000000000001 这个", "packages/adapter-codex-app-server/src/\nsession-timeline/index.ts", "codex/fix-login-page-2026-\n12-20-second", "apps/3f9a1c2e-7b4d-4e21-9c3a-5d8e7f6a1b2c/\nsrc/index2.ts"]) assert.equal(mask(text), text);
  for (let i = 0; i < 200; i++) for (const start of ["sk-", "eyJ", "hf_"]) { const key = `${random("base62", 10)}${start}${random("base62", 14)}`; assert.equal(leaked(key, mask(`看 ${key} 吧`)), false, key.replace(/[a-z]/g, "a").replace(/\d/g, "9")); }
});

test("messages of one stretch are covered by what the one before, the one after and the call they answer speak of", () => {
  const [digits, word] = [drawnFrom("0123456789", 6), drawnFrom("abcdefghjkmnpq", 8)], safe = (text: string): Masked => mask(text), cover = (...parts: Parameters<typeof coverTogether>[0]) => coverTogether(parts).map(String);
  const beside = (ahead: string, text: string) => coverTogether([{ text: safe(text) }], [{ text: safe(ahead) }]).map(String);
  assert.deepEqual(cover({ text: safe("服务器密码是多少？") }, { text: safe(digits) }, { text: safe("收到") }, { text: safe(digits) }), ["服务器密码是多少？", COVER, "收到", digits]);
  assert.deepEqual(cover({ text: safe(`发你了\n${digits}`) }, { text: safe("这个密码对吗") }), [`发你了\n${COVER}`, "这个密码对吗"]);
  assert.deepEqual(cover({ text: safe("cat .secrets/admin_password"), call: "a" }, { text: safe("跑着"), call: "b" }, { text: safe("没事"), answers: "b" }, { text: safe(word), answers: "a" }), ["cat .secrets/admin_password", "跑着", "没事", COVER]);
  assert.deepEqual(beside("口令发我一下\n\n", `${word}\n甲\n${digits}`), [`${COVER}\n甲\n${digits}`]);
  assert.deepEqual(beside("密码不在这\n用 amy@example.com", `${digits}\n${digits}`), [`${COVER}\n${COVER}`]); assert.deepEqual(beside("用 amy@example.com", `${digits}\n${digits}`), [`${COVER}\n${digits}`]);
  // Something between the question and the answer, and words that lead to a command which says nothing itself.
  assert.deepEqual(cover({ text: safe("登录密码？"), words: true }, { text: safe("ls"), call: "a" }, { text: safe(digits), answers: "a" }, { text: safe("好"), answers: "z" }, { text: safe(word), words: true }, { text: safe(word), words: true }), ["登录密码？", "ls", COVER, "好", COVER, word]);
  assert.deepEqual(cover({ text: safe("看看密码在哪"), words: true }, { text: safe("ls"), call: "a" }, { text: safe("甲"), answers: "a" }, { text: safe("ls -l"), call: "b" }, { text: safe(digits), answers: "b" }).at(-1), digits);
  assert.deepEqual(cover({ text: safe("# passwords\n1a\n2a\n3a\n4a\n5a\n6a"), call: "a" }, { text: safe("好"), words: true }, { text: safe(digits), answers: "a" }).at(-1), COVER);
  assert.deepEqual(coverTogether([{ text: safe(`甲\n${word}`) }], [], [{ text: safe("这个口令不对") }]).map(String), [`甲\n${COVER}`]);
  assert.deepEqual(cover({ text: safe("填 newPassword2 那格") }, { text: safe(digits) }).at(-1), COVER);
  // A command that speaks of a password anywhere in it, however long; of other messages, the last five lines and the first five.
  const far = "1a\n2a\n3a\n4a\n5a\n6a"; assert.deepEqual(cover({ text: safe(`${far}\ncat admin_password\n${far}`), call: "a" }, { text: safe(word), answers: "a" }).at(-1), COVER);
  assert.deepEqual([beside(`密码\n1a\n2a\n3a\n4a`, digits), beside(`密码\n1a\n2a\n3a\n4a\n5a`, digits)], [[COVER], [digits]]);
  assert.deepEqual([4, 5].map(n => coverTogether([{ text: safe(digits) }], [], [{ text: safe(`${"嗯\n".repeat(n)}密码`) }])[0]), [COVER, digits]);
  assert.equal(maskAfter("看看", `密码换了\n甲 ${digits}`), `密码换了\n甲 ${COVER}`);
  // A long line counts as several.
  assert.deepEqual([200, 1000].map(n => mask(`密码 ${"垫".repeat(n)} ${digits}`)), [200, 1000].map((n, i) => `密码 ${"垫".repeat(n)} ${i ? digits : COVER}`));
  // One that looks like nothing else goes everywhere in the stretch; a number does not.
  const strong = `Kd${drawnFrom("abcdefghjkmnpq", 4)}!${drawnFrom("23456789", 3)}`; assert.deepEqual(cover({ text: safe("密码？") }, { text: safe(strong) }, { text: safe("甲\n乙\n丙\n丁\n戊\n己") }, { text: safe(`用 ${strong} 进去了`) }).at(-1), `用 ${COVER} 进去了`);
});

test("in a command, a line that speaks of a password is not shown at all; its other lines and what it gave back are", () => {
  const half = drawnFrom("abcdefghjkmnpq", 6), digits = drawnFrom("0123456789", 6), shown = (command: unknown, more = {}) => String(maskValue({ command, ...more }));
  assert.equal(shown(`cd src\ngrep "${half}\\|password:" notes.txt | head\nls -la`, { description: "找密码那几行" }), `command：cd src\n${UNSHOWN}\nls -la\ndescription：找密码那几行`);
  assert.equal(maskValue({ cmd: `grep "${half}" password.txt` }), `cmd：${UNSHOWN}`);
  assert.equal(shown(["bash", "-lc", `login --passcode ${half}`]), `command：\n  - bash\n  - -lc\n  - ${UNSHOWN}`);
  // The line below is still near, and so is what the command gave back.
  assert.equal(shown(`echo 口令\n${half}\nls`), `command：${UNSHOWN}\n${COVER}\nls`);
  assert.deepEqual(coverTogether([{ text: maskValue({ command: "cat password.txt" }), call: "a" }, { text: mask(`${digits}\n甲\n乙\nls`), answers: "a" }]).map(String), [`command：${UNSHOWN}`, `${COVER}\n甲\n乙\nls`]);
  // Only commands: the same line said, or given back, is shown with what could be a value covered.
  for (const text of [mask(`grep "password:" notes.txt`), maskValue({ pattern: "password:", path: "notes.txt" })]) assert.doesNotMatch(text, new RegExp(UNSHOWN));
  // A key that runs on below a line not shown goes with it.
  const key = random("base62", 90); for (const tail of [`${key.slice(84)}Z9`, "Z9"]) assert.equal(shown(`export PASSWORD=${key.slice(0, 84)}\n${tail}\nls`), `command：${UNSHOWN}\n${COVER}\nls`);
});

test("a sentence after the word authorization stays, a key there does not", () => {
  const said = "authorization: the owner said that this may go on until the end of the week and no longer"; assert.equal(mask(said), said);
  const key = drawnFrom("abcdefghjkmnpqrstuvwxyz23456789", 12); for (const text of [`authorization: ${key}`, `authorization: Basic ${key}`, `authorization: use ${key} for the next one please`]) assert.doesNotMatch(mask(text), new RegExp(key), text.replace(key, "X"));
});

test("a password told once in a stretch is covered wherever it stands in it, and words that could be anything are not", () => {
  const known = knownIn([{ message: { content: [{ type: "text", text: "密码是 Bluefin@4471" }, { type: "tool_use", input: { password: "Kestrel_88x" } }, { type: "text", text: "密码是 246813，另一个 password: opensesame" }] } }]);
  assert.equal(mask("🔑 Bluefin@4471, then xBluefin@4471x and Kestrel_88x", known), `🔑 ${COVER}, then x${COVER}x and ${COVER}`);
  assert.equal(mask("246813 opensesame", known), "246813 opensesame"); assert.equal(mask("🔑 Bluefin@4471"), "🔑 Bluefin@4471");
  assert.equal(maskValue({ note: "Bluefin@4471" }, known), `note：${COVER}`);
  assert.equal(maskAfter("服务器密码：", "Harbor2071\n第二行", undefined), `${COVER}\n第二行`, "a paste is read as the line after the words it came with"); assert.equal(maskAfter("看这段：", "第一行\n第二行"), "第一行\n第二行");
  assert.equal(maskValue({ list: ["  两格开头", "b"] }), "list：\n  -   两格开头\n  - b", "blanks at the start are the original's");
});

test("what only says where a value is kept, or is code after a closed quote, stays", () => {
  for (const text of ['PASSWORD="$(cat .secrets/db)"', 'password: "${DB_PASSWORD}"', 'if (!header.startsWith("Bearer ")) return refuse("no login"); const rest = header.slice(7);', "authorizationScope: project", "authorization：使用者说可以", "mcp__some_session_mgmt__get_session_events"]) assert.equal(mask(text), text);
  assert.equal(mask('PASSWORD="$(cat .secrets/db)hunter22x"').includes("hunter22x"), false);
});

test("one thing covered does not hide what tells of the next", () => {
  // The address looks random itself; the password is known only by the address before it.
  for (let i = 0; i < 50; i++) { const value = `${random("base32", 14)}79`; assert.equal(mask(`account ${random("base36", 20)}@example.compass: ${value} Thanks`).includes(value), false); }
  assert.equal(mask("prod-k8f2j3h4x9-m2q7-db-password: hunter22x").includes("hunter22x"), false);
});

test("a string broken over two lines or put together from two is looked at as one", () => {
  const made = random("base62", 40);
  for (const text of [`see ${made.slice(0, 20)}\n${made.slice(20)} there`, `see ${made.slice(0, 30)}\\\n    ${made.slice(30)} there`, `"${made.slice(0, 20)}" + "${made.slice(20)}"`, `see ${made.slice(0, 20)}\n    ${made.slice(20)} there`, `> ${made.slice(0, 20)}\n> ${made.slice(20)}`, `{"out":"${made.slice(0, 20)}\\n${made.slice(20)}"}`]) assert.equal(leaked(made, mask(text)), false, text);
  const list = "aaaaaaaa-0000-4000-8000-000000000001\nbbbbbbbb-0000-4000-8000-000000000002\npackages/contracts/src/index.ts\npackages/core/src/workflow.ts"; assert.equal(mask(list), list);
});

test("a parsed value is covered by the names around it, at any depth", () => {
  const shown = maskValue({ command: "ls", password: "p1", env: [{ name: "DEPLOY_TOKEN", value: "p2" }], secrets: { a: "p3", b: ["p4"] }, inputTokens: 1200, nested: JSON.stringify({ token: "p5" }), pin: { cookie: 12345678901 } });
  for (const plain of ["p1", "p2", "p3", "p4", "p5", "12345678901"]) assert.equal(shown.includes(plain), false, plain);
  assert.match(shown, /command：ls/); assert.match(shown, /inputTokens：1200/);
});

test("ten thousand random strings of 24 to 80 characters leave no eight in a row", () => {
  const wraps = [(s: string) => s, (s: string) => `拿到了 ${s}，先放着`, (s: string) => `/api/files/${s}/content`, (s: string) => `id=${s};next`, (s: string) => JSON.stringify({ note: s }), (s: string) => `see packages/core/src/${s}`];
  const left = new Map<string, number>(); let n = 0;
  for (let round = 0; n < 10_000; round++) for (const alphabet of alphabets) for (const wrap of wraps) {
    const secret = random(alphabet, 24 + (round * 7) % 57); n++;
    if (leaked(secret, mask(wrap(secret)))) left.set(alphabet, (left.get(alphabet) ?? 0) + 1);
  }
  assert.deepEqual([...left], []);
});

test("ordinary writing, paths, dates, numbers and session numbers are given back unchanged", () => {
  for (const text of ["packages/adapter-codex-app-server/src/session-timeline/index.ts:120", "2026-12-20T07:13:00.123Z 到 2026-12-21", "claude:aaaaaaaa-0000-4000-8000-000000000001:1234567890-2345678901:0123456789ab", "local_aaaaaaaa-0000-4000-8000-000000000001",
    "feat/keep-the-long-branch-name-readable", "the token is missing", "只存令牌的指纹，不存令牌", "password: string;", "token: null", "input_tokens: 1234, output_tokens: 56", "https://github.com/acme/widget/pull/1043/files", "commit 1a53906ae 和 38e1b51ca", "function listSessionAttentionItems(sessionId: string): Promise<SessionAttentionItem[]>",
    "zhongguo-shanghai-beijing-guangzhou/wendang/shuoming.md", "密码只存指纹，不存原文", "密码放在 .env.local 里", "密码 必填", "password is required", "pass: 47, fail: 0", "pass: boolean", "bob@example.com 2026-12-20 说的", "bob@example.com, amy@example.com", "bob@example.com\nhttps://example.com/a1", "| 名字 | 说明 |\n| --- | --- |\n| a1b2 | c3d4 |", "echo a1b2 | wc -c", "send \"hello\""]) assert.equal(mask(text), text);
  assert.equal(mask("1a53906ae0000000000000000000000000000000"), `1a53906${COVER}`, "a full commit number keeps enough to look it up");
});

test("covering twice changes nothing, and a covered value does not shield what is glued to it", () => {
  for (const text of [`token: ${random("base62", 40)}`, 'password = "a b"', `cookie: a=b; c=${random("hex", 32)}`, `x ${random("base64", 70)} y`]) assert.equal(mask(mask(text)), mask(text));
  for (const text of [`token: ${COVER}hunter22x`, `token ${COVER}hunter22x`, `令牌 ab${COVER}hunter22x`, `Bearer ${COVER}.hunter22x`, `tokens: [${COVER}hunter22x, ${COVER}]`, `{"token": {a: ${COVER}hunter22x}}`, "{token: {a: hunter22x, b: { c: hunter22x }}}", "secrets: [{ kind: x, a:hunter22x }]"]) assert.equal(mask(text).includes("hunter22x"), false, text);
});

test("pictures are named, not given", () => {
  assert.equal(mask(`<img src="data:image/png;base64,${random("base64", 400)}">`), `<img src="${IMAGE}">`);
});

test("long and strange lines cost time in proportion", () => {
  const strange: Record<string, string> = { names: "token".repeat(100_000), letters: "a".repeat(500_000), addresses: "://a:b".repeat(80_000), quotes: '"'.repeat(300_000), brackets: "[".repeat(200_000), flags: `mysql ${"-x ".repeat(100_000)}`, "names and brackets": "token:[".repeat(40_000),
    backslashes: "\\".repeat(200_000), "flag letters": `htpasswd -${"b".repeat(200_000)}`, "mail addresses": "a@b.example ".repeat(40_000), "table rows": "| 密码 | 值 |\n".repeat(30_000), "line ends": "密码\n".repeat(60_000), blanks: " ".repeat(300_000), dots: "a.".repeat(200_000) };
  for (const [name, text] of Object.entries(strange)) { const begun = performance.now(); mask(text); assert.ok(performance.now() - begun < 5_000, name); }
  for (const text of ["<pasted_content ".repeat(30_000), "<system-reminder>".repeat(30_000), "<pasted_content id=1>".repeat(30_000)]) { const begun = performance.now(); partsOf(text); assert.ok(performance.now() - begun < 5_000, text.slice(0, 21)); }
});

test("only mask.ts declares text safe", () => {
  const folder = new URL("../src/", import.meta.url);
  for (const name of readdirSync(folder)) if (name !== "mask.ts") assert.doesNotMatch(readFileSync(new URL(name, folder), "utf8"), /as (?:unknown as )?Masked/, name);
});
