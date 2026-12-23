const fs = require('fs'), path = require('path');
const root = process.argv[2];
let bad = 0;
const files = ['background.js',
  ...fs.readdirSync(path.join(root, 'common')).map((f) => 'common/' + f),
  ...fs.readdirSync(path.join(root, 'pages')).filter((f) => f.endsWith('.js')).map((f) => 'pages/' + f)];
for (const f of files) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    const target = path.join(root, path.dirname(f), m[2]);
    if (!fs.existsSync(target)) { console.log('MISSING FILE', f, m[2]); bad++; continue; }
    const tsrc = fs.readFileSync(target, 'utf8');
    for (const name of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const re = new RegExp('export (async )?(function|const|let) ' + name + '(?![A-Za-z0-9_$])');
      if (!re.test(tsrc)) { console.log('MISSING EXPORT', name, 'in', m[2], '(from ' + f + ')'); bad++; }
    }
  }
}
console.log(bad ? 'IMPORT CHECK FAILED' : 'OK   imports/exports (' + files.length + ' archivos)');
process.exit(bad ? 1 : 0);
