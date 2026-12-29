import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRegistry } from '../mcp/server.js'
import { publishDocuments } from '../lib/document-output.js'

const python = process.env.ENSP_TEST_PYTHON || process.env.ENSP_PYTHON || 'python'
const dependency = spawnSync(python, ['-c', 'import docx, PIL, lxml'], { windowsHide: true })
const office = { skip: dependency.status === 0 ? false : 'requires the locked Python document dependencies' }
const run = (root, script, ...args) => execFileSync(python, ['-X', 'utf8', '-c', script, ...args],
  { cwd: root, encoding: 'utf8', windowsHide: true })
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ensp-report-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { tools, exec } = createRegistry({ workspace: dir, overrides: { diagnosticLogging: false, pythonExecutable: python } })
  const call = (name, args) => tools.find(tool => tool.name === name).handler(args, exec)
  const doc = args => call('ensp_doc', { title: '实验', output_dir: '.', sections: [
    { heading: '步骤1 配置', commands: ['password cipher OTHER-KEY'], paragraphs: ['Key=demo-secret'],
      images: [{ path: '_probe-used.png', caption: 'demo-secret' }] },
  ], credentials: [{ item: '账号', value: 'demo-secret' }], ...args })
  const ref = args => call('ensp_ref', args)
  const path = name => join(dir, name)
  const contents = name => readFile(path(name), 'utf8')
  return { dir, doc, ref, path, contents }
}
function pictures(dir) {
  run(dir, `from PIL import Image
for name in ['_probe-used.png','_unrelated.png','_probe-unused.jpg']:
    Image.new('RGB',(16,16)).save(name)
from docx import Document
doc = Document()
doc.add_paragraph('步骤10 其他')
doc.add_paragraph('')
doc.add_paragraph('步骤1 配置')
doc.add_paragraph('')
doc.save('模板.docx')`)
}
const xml = (dir, filename) => run(dir, 'import sys,zipfile;print(zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode())', filename)
test('Word builds both reports, masks body credentials, locates step 1 after step 10 and keeps all source images', office, async t => {
  const { dir, doc, ref } = await fixture(t)
  pictures(dir)
  const result = await doc({ template_path: '模板.docx', notes: ['demo-secret'] })
  assert.equal(result.ok, true)
  assert.equal(result.verification.addedImages, 1)
  assert.equal(result.verification.textUnchanged, true)
  const captioned = xml(dir, result.captioned), bare = xml(dir, result.bare)
  assert.match(captioned, /\[REDACTED\]/)
  assert.doesNotMatch(captioned, /demo-secret|OTHER-KEY/)
  assert.ok(bare.indexOf('<a:blip ') > bare.indexOf('步骤1 配置'))
  assert.deepEqual(result.cleaned, [])
  assert.deepEqual((await readdir(dir)).sort(), ['_probe-unused.jpg','_probe-used.png','_unrelated.png','实验-纯截图版.docx','实验-说明版.docx','模板.docx'].sort())
  const text = await ref({ path: result.captioned })
  assert.match(text.preview, /步骤1 配置/)
  assert.doesNotMatch(text.preview, /demo-secret|OTHER-KEY/)
  assert.equal((await ref({ path: result.captioned })).cached, true)
})
test('explicit probe cleanup spares used images, other underscore files and sensitive copies require opt-in', office, async t => {
  const { dir, doc, path } = await fixture(t)
  pictures(dir)
  await link(path('_probe-used.png'), path('_probe-used-alias.png'))
  const result = await doc({ clean_probe: true, include_sensitive_credentials: true })
  assert.deepEqual(result.cleaned, [path('_probe-unused.jpg')])
  assert.match(xml(dir, result.captioned), /demo-secret/)
  assert.doesNotMatch(xml(dir, result.bare), /demo-secret/)
  assert.ok((await readdir(dir)).includes('_probe-used-alias.png'))
})
test('failed template fill leaves old and new output paths intact and no work directory', office, async t => {
  const { dir, doc, path, contents } = await fixture(t)
  pictures(dir)
  await writeFile(path('实验-说明版.docx'), 'existing report')
  const before = await readdir(dir)
  await assert.rejects(doc({ template_path: '模板.docx', allow_overwrite: true, clean_probe: true,
    sections: [{ heading: '步骤3', images: [{ path: '_probe-used.png' }] }] }), /template has no paragraph/)
  assert.equal(await contents('实验-说明版.docx'), 'existing report')
  assert.deepEqual(await readdir(dir), before)
  await assert.rejects(doc({ allow_overwrite: true, sections: [{ heading: '步骤1', images: [{}] }] }), /image.*path/)
  await link(path('模板.docx'), path('实验-纯截图版.docx'))
  await assert.rejects(doc({ template_path: '模板.docx', allow_overwrite: true }), /input|source/)
  assert.equal(await contents('实验-说明版.docx'), 'existing report')
})
test('reference conversion never rewrites sources or stale neighbors implicitly', async t => {
  const { path, contents, ref } = await fixture(t)
  const original = 'user text  \r\n\r\n'
  await writeFile(path('data.txt'), original)
  await link(path('data.txt'), path('alias.txt'))
  assert.equal((await ref({ path: 'data.txt' })).preview, original)
  for (const out of ['data.txt','alias.txt','report.docx']) {
    await assert.rejects(ref({ path: 'data.txt', out, allow_overwrite: true }), /source|input|\.txt/)
  }
  assert.equal(await contents('data.txt'), original)
  await writeFile(path('data.md'), 'new notes')
  await utimes(path('data.txt'), 1, 1)
  await assert.rejects(ref({ path: 'data.md' }), /already exists/)
  assert.equal(await contents('data.txt'), original)
  await assert.rejects(ref({ path: 'data.md', preview_chars: -1 }), /preview_chars/)
  await assert.rejects(ref({ path: 'data.md', allow_overwrite: true, out: 'data.md' }), /source|input|\.txt/)
})
test('cancellation between final copies restores the original and a competing writer wins exclusive creation', async t => {
  const { dir, path, contents } = await fixture(t)
  const outputs = [path('first.docx'), path('second.docx')]
  await writeFile(outputs[0], 'old')
  const build = staged => Promise.all(staged.map(file => writeFile(file, 'new')))
  let calls = 0
  await assert.rejects(publishDocuments(outputs, [], true, build, () => {
    if (++calls === 2) throw new Error('cancelled')
  }), /cancelled/)
  assert.equal(await contents('first.docx'), 'old')
  assert.deepEqual(await readdir(dir), ['first.docx'])
  await assert.rejects(publishDocuments(outputs, [], true, async staged => {
    await build(staged)
    await writeFile(outputs[1], 'external')
  }, () => {}), /EEXIST/)
  assert.equal(await contents('first.docx'), 'old')
  assert.equal(await contents('second.docx'), 'external')
  assert.deepEqual((await readdir(dir)).sort(), ['first.docx', 'second.docx'])
})
test('reference conversion preserves the last good dump if input decoding fails', office, async t => {
  const { path, contents, ref } = await fixture(t)
  await writeFile(path('reference.txt'), 'last good')
  await writeFile(path('reference.md'), Buffer.from([255, 254, 128]))
  await assert.rejects(ref({ path: 'reference.md', allow_overwrite: true }), /UnicodeDecodeError/)
  assert.equal(await contents('reference.txt'), 'last good')
  await writeFile(path('reference.md'), '中文')
  assert.equal((await ref({ path: 'reference.md', allow_overwrite: true })).preview.trim(), '中文')
})
test('PPTX extracts slides in presentation order, including table text, with the locked dependencies', office, async t => {
  const { dir, ref } = await fixture(t)
  run(dir, `from zipfile import ZipFile
with ZipFile('演示.pptx','w') as z:
    z.writestr('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId r:id="r2"/><p:sldId r:id="r1"/></p:sldIdLst></p:presentation>')
    z.writestr('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="/ppt/slides/slide2.xml"/></Relationships>')
    for i, body in enumerate(['<a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>表格</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>', '<a:p><a:r><a:t>路由</a:t></a:r></a:p>'], 1):
        z.writestr(f'ppt/slides/slide{i}.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'+body+'</p:sld>')`)
  const result = await ref({ path: '演示.pptx' })
  assert.match(result.preview, /第 1 页.*路由.*第 2 页.*表格/s)
})
