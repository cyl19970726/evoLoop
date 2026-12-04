// An opt-in block at the start of the fixed Task body. Each value is one plain-text paragraph on one line.
export function taskOpinionPrompt(content: string): { context: string; question: string } | null {
  const block = content.replace(/\r\n/g, "\n");
  const fields = /^(?:[ \t]*\n)*## 请你给意见\n[ \t]*\n决定：([^\n]+)\n[ \t]*\n问题：([^\n]+)(?:\n[ \t]*\n|\n?$)/u.exec(block);
  if (!fields || !fields[1]!.trim() || !fields[2]!.trim()) return null;
  return { context: fields[1]!.trim(), question: fields[2]!.trim() };
}

export const taskOpinionReason = "指定使用者本人查阅本次固定成果后提交意见。是否采纳或实施，由后续决定。";
