import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function cliWrite(cli, command) {
  const dir = mkdtempSync(join(tmpdir(),"evoloop-merge-"));
  try {
    const file = join(dir,"command.json");
    writeFileSync(file,JSON.stringify(command),{mode:0o600});
    try { return cli("command","run",file); }
    catch (e) {
      if (e.status !== 3) throw e;
      const receipt = cli("receipts","retry",command.operationId);
      if (receipt.state !== "confirmed" || receipt.operationId !== command.operationId) throw e;
      return receipt.result;
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
