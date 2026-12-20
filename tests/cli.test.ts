import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,readFile,writeFile,rm,readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');
function cli(args:string[]){return spawnSync(process.execPath,[join(project,'src','cli.ts'),...args],{
  cwd:project,encoding:'utf8',env:{...process.env,PATH:dirname(process.execPath)+(process.platform==='win32'?';':':')+process.env.PATH},timeout:60000,
});}
test('CLI help and version are runnable without a repository',()=>{
  const help=cli(['--help']);assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/Branch Compare/);
  const version=cli(['--version']);assert.equal(version.status,0,version.stderr);assert.match(version.stdout,/0\.1\.0/);
});
test('actual CLI finds a no-conflict interaction and replays pinned commits after refs move',async()=>{
  const root=await mkdtemp(join(tmpdir(),'branch-cli-test-'));
  try {
    const {createDemo}=await import('../examples/create-demo.mjs');
    const repo=join(root,'repo'),out=join(root,'report');await createDemo(repo);
    await writeFile(join(repo,'untracked-personal.txt'),'KEEP');
    const args=['run','--repo',repo,'--base','main','--ref','lower-quota','--ref','docs','--ref','larger-request','--out',out,'--','node','--test','check.test.mjs'];
    const run=cli(args);assert.equal(run.status,1,run.stderr);
    const report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
    const summary=cli(['summary',join(out,'report.json')]);
    assert.equal(summary.status,1,summary.stderr);
    assert.deepEqual(JSON.parse(summary.stdout),{cells:10,counts:{passed:8,'test-failed':2},interactionFailures:['pair-0-2','pair-2-0']});
    const orders=cli(['summary',join(out,'report.json'),'--orders']);
    assert.equal(orders.status,1);
    const comparisons=JSON.parse(orders.stdout);
    assert.equal(comparisons.length,3);
    assert.deepEqual(comparisons[1].orders, ['pair-0-2','pair-2-0'].map(id=>({id,status:'test-failed'})));
    assert.equal(comparisons[1].statusChanged,false);
    assert.equal(comparisons[1].treeChanged,false);
    const grouped=cli(['summary',join(out,'report.json'),'--by-ref']);
    assert.equal(grouped.status,1);
    const byRef=JSON.parse(grouped.stdout);
    assert.deepEqual(byRef.map((r:any)=>[r.label,r.single]),report.refs.map((ref:any)=>[ref.label,'passed']));
    const failures=['pair-0-2','pair-2-0'].map(id=>({id,status:'test-failed',interactionFailure:true}));
    assert.deepEqual(byRef.map((r:any)=>r.affectedPairs),[failures,[],failures]);
    assert.equal(cli(['summary',join(out,'report.json'),'--by-ref','--issues-only']).status,2);
    const issues=cli(['summary',join(out,'report.json'),'--issues-only']);
    assert.equal(issues.status,1);
    assert.deepEqual(JSON.parse(issues.stdout),report.cells.filter((c:any)=>c.status!=='passed')
      .map((c:any)=>({id:c.id,status:c.status,exitCode:c.exitCode,interactionFailure:c.interactionFailure})));
    assert.equal(cli(['summary',join(out,'report.json'),'--unexpected']).status,2);
    const ranked=cli(['summary',join(out,'report.json'),'--slowest','3']);
    assert.equal(ranked.status,1,ranked.stderr);
    assert.deepEqual(JSON.parse(ranked.stdout).slowest, [...report.cells]
      .sort((a,b)=>b.elapsedMs-a.elapsedMs).slice(0,3)
      .map(({id,status,elapsedMs})=>({id,status,elapsedMs})));
    assert.equal(cli(['summary',join(out,'report.json'),'--slowest','27']).status,2);
    assert.equal(report.cells.length,10);assert.equal(report.cells.filter((c:any)=>c.interactionFailure).length,2);
    assert.equal(report.cells.find((c:any)=>c.id==='pair-0-2').status,'test-failed');
    assert.equal(report.cells.find((c:any)=>c.id==='pair-2-0').status,'test-failed');
    assert.ok(report.cells.slice(0,4).every((c:any)=>c.status==='passed'));
    assert.equal(report.commandRedacted,false);assert.match(await readFile(join(out,'report.html'),'utf8'),/Branch Compare/);
    assert.equal(await readFile(join(repo,'untracked-personal.txt'),'utf8'),'KEEP');
    const moved=spawnSync('git',['-C',repo,'branch','-f','lower-quota','larger-request'],{encoding:'utf8'});assert.equal(moved.status,0,moved.stderr);
    const replay=cli(['reproduce','--repo',repo,'--report',join(out,'report.json'),'--cell','pair-0-2','--out',join(root,'replay')]);
    assert.equal(replay.status,1,replay.stderr);
    assert.ok(replay.stderr.includes(report.base.sha));
    assert.ok(replay.stderr.indexOf(report.refs[0].sha)<replay.stderr.indexOf(report.refs[2].sha));
    assert.ok(replay.stderr.includes(report.refs[2].sha));
    const replayReport=JSON.parse(await readFile(join(root,'replay','report.json'),'utf8'));
    const selected=replayReport.cells.find((c:any)=>c.id==='pair-0-2');
    assert.equal(selected.status,'test-failed');assert.equal(selected.treeSha,report.cells.find((c:any)=>c.id==='pair-0-2').treeSha);
    assert.ok(replayReport.cells.filter((c:any)=>c.id!=='pair-0-2').every((c:any)=>c.status==='not-run'));
    assert.deepEqual(replayReport.refs,report.refs);
    const partial=cli(['summary',join(root,'replay','report.json'),'--orders']);
    assert.equal(JSON.parse(partial.stdout)[1].statusChanged,null);
    assert.equal(JSON.parse(partial.stdout)[1].treeChanged,null);
    const timings=cli(['summary',join(root,'replay','report.json'),'--slowest','26']);
    assert.deepEqual(JSON.parse(timings.stdout).slowest.map((item:any)=>item.id), [selected.id]);
    const redactedFile=join(root,'redacted.json');
    await writeFile(redactedFile,JSON.stringify({...report,commandRedacted:true,command:{mode:'argv',argv:['[REDACTED]']}}));
    const blockedOut=join(root,'blocked-replay');
    const blocked=cli(['reproduce','--repo',repo,'--report',redactedFile,'--cell','pair-0-2','--out',blockedOut]);
    assert.equal(blocked.status,2);assert.match(blocked.stderr,/Supply a replacement/);
    assert.ok(!(await readdir(root)).includes('blocked-replay'));
    const override=cli(['reproduce','--repo',repo,'--report',redactedFile,'--cell','pair-0-2','--out',join(root,'override-replay'),'--','node','--test','check.test.mjs']);
    assert.equal(override.status,1,override.stderr);
    const overridden=JSON.parse(await readFile(join(root,'override-replay','report.json'),'utf8'));
    assert.equal(overridden.cells.find((c:any)=>c.id==='pair-0-2').treeSha,selected.treeSha);
    assert.equal(overridden.commandRedacted,false);

    const mismatchedFile = join(root, 'mismatched-tree.json');
    const differentTree = selected.treeSha === '0'.repeat(40) ? '1'.repeat(40) : '0'.repeat(40);
    const mismatchedCells = report.cells.map((cell: any) =>
      cell.id === selected.id ? { ...cell, treeSha: differentTree } : cell);
    await writeFile(mismatchedFile, JSON.stringify({ ...report, cells: mismatchedCells }));
    for (const largeLog of [false, true]) {
      const mismatchOut = join(root, largeLog ? 'large-mismatch-replay' : 'mismatch-replay');
      const mismatchArgs = [
        'reproduce', '--repo', repo, '--report', mismatchedFile, '--cell', selected.id, '--out', mismatchOut,
      ];
      if (largeLog) mismatchArgs.push('--', process.execPath, '-e', "process.stdout.write('x'.repeat(300000))");
      const mismatch = cli(mismatchArgs);
      assert.equal(mismatch.status, 2, mismatch.stderr);
      const mismatchReport = JSON.parse(await readFile(join(mismatchOut, 'report.json'), 'utf8'));
      const mismatchCell = mismatchReport.cells.find((cell: any) => cell.id === selected.id);
      assert.equal(mismatchCell.status, 'error');
      assert.equal(mismatchCell.treeSha, selected.treeSha);
      assert.match(mismatchCell.log, /^Replayed tree differs from the recorded tree\.\n/);
      assert.equal(mismatchCell.logTruncated, largeLog);
      if (largeLog) assert.equal(Buffer.byteLength(mismatchCell.log), 256 * 1024);
    }

    const second=cli(args);assert.equal(second.status,2);assert.deepEqual(JSON.parse(await readFile(join(out,'report.json'),'utf8')),report);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('source protection uses repository root even when --repo points to a nested directory',async()=>{
  const root=await mkdtemp(join(tmpdir(),'branch-cli-test-'));
  try {
    const {createDemo}=await import('../examples/create-demo.mjs');const repo=join(root,'repo');await createDemo(repo);await mkdir(join(repo,'nested'));
    const run=cli(['run','--repo',join(repo,'nested'),'--base','main','--ref','lower-quota','--ref','larger-request','--out',join(repo,'report'),'--test','node --test']);
    assert.equal(run.status,2,run.stderr);assert.ok(!(await readdir(repo)).includes('report'));
  }finally{await rm(root,{recursive:true,force:true});}
});
test('malformed replay data is rejected without running its test command',async()=>{
  const root=await mkdtemp(join(tmpdir(),'branch-cli-test-'));
  try {
    const file=join(root,'bad.json');await writeFile(file,JSON.stringify({schemaVersion:1,command:{mode:'shell',text:'arbitrary-command'}}));
    const run=cli(['reproduce','--repo',root,'--report',file,'--cell','base','--out',join(root,'report')]);
    assert.equal(run.status,2);assert.deepEqual(await readdir(root),['bad.json']);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('plan previews both merge orders without a repository',()=>{
  const result=cli(['plan','2']);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).map((cell:{id:string})=>cell.id),
    ['base','single-0','single-1','pair-0-1','pair-1-0']);
  assert.equal(cli(['plan','6']).status,2);
});
