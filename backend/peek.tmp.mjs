const base = 'http://localhost:8080/api';
const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) });
const cookie = login.headers.get('set-cookie')?.split(';')[0];
const id = 'd59c173b';
const v = await (await fetch(`${base}/servers/${id}/restore-points`, { headers: { cookie } })).json();
console.log(JSON.stringify({ currentTree: v.currentTree, currentRun: v.currentRun, runs: v.runs.map((r) => [r.id, r.treeId, r.sourceSerial, r.source]),
  autosaves: v.autosaves.map((a) => [a.serial, a.runId, a.available, a.holds]), points: v.points.map((p) => [p.name, p.kind, p.tree, p.run, p.after]), prune: v.prune }));
const ev = await (await fetch(`${base}/servers/${id}/events`, { headers: { cookie } })).json();
console.log(ev.events.slice(0, 6).map((e) => `${e.at} ${e.kind} ${e.message}`).join('\n'));
