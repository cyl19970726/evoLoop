import type { Capability } from "./capabilities.js";

export const capabilityName: Record<Capability, string> = {
  "edit-code": "读写代码", "run-commands": "跑命令", "see-images": "看图", "open-pages": "打开页面", "ask-in-turn": "当场提问",
};

/** How each is tried, step by step, for who reads that an agent can do it. The questions themselves: apps/coordinator/src/capability-trial/questions.ts. */
export const capabilityTried: Record<Capability, readonly string[]> = {
  "edit-code": ["给它一个算错的小函数", "它自己改好", "系统拿没见过的数算一遍，都对才算会"],
  "run-commands": ["给它一小段程序，真跑了才知道打印什么", "它在命令行里跑", "说得出打印的那个数才算会"],
  "see-images": ["给它一张图，画着三个颜色的框", "它自己看", "说得出红框里写的字才算会"],
  "open-pages": ["给它一个网址，口令要页面打开以后才出来", "它用浏览器打开", "真打开过，口令又对，才算会"],
  "ask-in-turn": ["让它问一句今天的暗号", "它停下来等回答", "说得出听到的暗号才算会"],
};
