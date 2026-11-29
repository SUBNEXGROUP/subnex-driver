/* Отчёты → Итоги месяца в настоящем Chromium с поддельным Supabase.
   Запуск: node _test/reports.smoke.mjs  (PW_CHROMIUM=путь — свой Chromium, если версия playwright другая). */
import { createRequire } from 'module';
import { execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFrom = (dir) => createRequire(path.join(dir, 'x.js'));
let chromium;
try {
  ({ chromium } = requireFrom(root)('playwright'));
} catch {
  ({ chromium } = requireFrom(execSync('npm root -g').toString().trim())('playwright'));
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' }).end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, r));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const mock = fs.readFileSync(path.join(root, '_test', 'mock-supabase.js'), 'utf8');
/* pdfmake заменяется заглушкой, которая запоминает документ — проверяем содержимое PDF, а не картинку. */
const pdfStub = `window.pdfMake={createPdf:(d)=>({download:(n,cb)=>{(window.__pdfs=window.__pdfs||[]).push({name:n,doc:d});cb&&cb();}})};`;

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = '') => {
  cond ? pass++ : fail++;
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : ' ' + extra));
};
/* ExcelJS — из локального node_modules (EXCELJS=путь к exceljs.min.js), иначе проверка Excel пропускается. */
const excelJsPath = process.env.EXCELJS || path.join(root, 'node_modules', 'exceljs', 'dist', 'exceljs.min.js');
const haveExcel = fs.existsSync(excelJsPath);
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
async function open(lang) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await page.addInitScript((l) => {
    localStorage.setItem('subnex_lang', l);
    window.__reportFixture = true;
  }, lang);
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    if (/supabase-js|supabase\.min\.js/.test(u))
      return route.fulfill({ contentType: 'text/javascript', body: `window.__role='admin';` + mock });
    if (/pdfmake/.test(u) && !/vfs/.test(u)) return route.fulfill({ contentType: 'text/javascript', body: pdfStub });
    if (/exceljs/.test(u) && haveExcel) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(excelJsPath, 'utf8') });
    if (/bank-holidays/.test(u)) return route.fulfill({ contentType: 'application/json', body: '{"england-and-wales":{"events":[]}}' });
    return route.fulfill({ status: 204, body: '' });
  });
  page.on('dialog', (d) => d.accept());
  await page.goto(base + 'admin.html#reports');
  await page.waitForSelector('#mo-tiles .tile', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('#mo-tiles [data-mo-cat]').length === 4, null, { timeout: 15000 });
  return { page, errors };
}

{
  const { page, errors } = await open('ru');
  ok('ru: вкладка «Итоги месяца» открыта по умолчанию', await page.isVisible('#rp-month'));
  const tiles = await page.$$eval('#mo-tiles .tile', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').toLowerCase()));
  ok('ru: пять плиток — итог + 4 категории', tiles.length === 5, JSON.stringify(tiles));
  ok('ru: всего сделано 4 (убранная оператором не считается)', /сделано адресов за месяц 4 не сделано: 2/.test(tiles[0]), tiles[0]);
  ok('ru: Partner Email — 1 сделан, 1 не сделан', /partner email 1 не сделано: 1/.test(tiles[1]), tiles[1]);
  ok('ru: Partner WhatsApp — 1', /partner whatsapp 1 не сделано: 0/.test(tiles[2]), tiles[2]);
  ok('ru: Missing — 1', /missing collections 1/.test(tiles[3]), tiles[3]);
  ok('ru: SUBNEX — 1 сделан, 1 закрыт', /subnex collections 1 не сделано: 1/.test(tiles[4]), tiles[4]);
  /* 29.11: в «Отчётах» по адресам остались только Excel по категориям; PDF, CSV и вкладка «Партнёрам» убраны. */
  const rep = await page.innerHTML('section[data-page="reports"]');
  ok('ru: у каждой категории кнопка Excel', (await page.$$('#mo-tiles button[data-mo-xlsx]')).length === 4);
  ok('ru: нет PDF и CSV по адресам', !/monthAllPdf|monthCsv|data-mo-pdf|data-mo-csv|eventsPdf|eventsCsv|allCharityPdf|charitySummaryPdf/.test(rep));
  ok('ru: вкладки «Партнёрам» нет', !(await page.$('#rp-charity')) && !(await page.$('#rp-tabs [data-sub="charity"]')));
  ok('ru: таблиц адресов на экране нет', !(await page.$('#mo-tiles table, #mo-cats')));
  await page.click('#rp-tabs [data-sub="events"]');
  await page.waitForSelector('#rp-events:not([hidden])');
  ok('ru: «Что случилось» на месте', await page.isVisible('#ev-tbody'));
  await page.click('#rp-tabs [data-sub="hosts"]');
  ok('ru: «Хостам» (контейнеры) на месте', await page.isVisible('#rp-hosts') && (await page.$('button[onclick="allHostPdf()"]')) !== null);
  await page.click('#rp-tabs [data-sub="month"]');
  if (haveExcel) {
    const ExcelJS = createRequire(excelJsPath)(excelJsPath);
    const readX = async (src) => {
      const [d] = await Promise.all([page.waitForEvent('download'), page.click(`[data-mo-xlsx="${src}"]`)]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(fs.readFileSync(await d.path()));
      const ws = wb.getWorksheet('Collections');
      const grid = [];
      /* Читатель ExcelJS теряет нулевой результат формулы (в файле <v>0</v> есть), поэтому формула без result — это 0. */
      ws.eachRow((row, n) => (grid[n] = row.values.map((v) => (v && typeof v === 'object' && 'formula' in v ? (v.result ?? 0) : v))));
      const f = (r, c) => ws.getCell(r, c).formula;
      const fill = (r, c) => ws.getCell(r, c).fill?.fgColor?.argb;
      return { name: d.suggestedFilename(), grid, f, fill };
    };
    const em = await readX('partner_email');
    const hr = em.grid.findIndex((r) => r && r.includes('Name'));
    const head = em.grid[hr];
    ok('xlsx: колонки таблицы прежние', head.join('|') === '||Name|Collection Date|Address|Phone|N/bags|Status|Notes|Charity', head.join('|'));
    const rowOf = (g, t) => g.find((r) => r && r.some((v) => typeof v === 'string' && v.includes(t)));
    ok('xlsx: N/bags = отметка водителя (6, не «4 to 10»)', rowOf(em.grid, '1 Email Street')?.[6] === 6, JSON.stringify(rowOf(em.grid, '1 Email Street')));
    ok('xlsx: у несделанного мешков нет', rowOf(em.grid, '2 Email Street')?.[6] == null);
    ok('xlsx: сводка — Collected · Not collected · Bags · Weight (kg) · Charity', em.grid[2]?.slice(4, 10).join('|') === 'Addresses|Collected|Not collected|Bags|Weight (kg)|Charity', JSON.stringify(em.grid[2]));
    const sh = rowOf(em.grid.slice(0, hr), 'Shelter Cymru');
    ok('xlsx: Shelter Cymru — 1 сделан, 1 нет, 6 мешков (несделанный не считается), 24 кг', sh?.slice(5, 9).join('|') === '1|1|6|24', JSON.stringify(sh));
    const tot = rowOf(em.grid.slice(0, hr), 'Total');
    ok('xlsx: Total — 1 / 1 / 6 / 24', tot?.slice(5, 9).join('|') === '1|1|6|24', JSON.stringify(tot));
    const shR = em.grid.findIndex((r) => r === sh);
    const totR = em.grid.findIndex((r) => r === tot);
    ok(
      'xlsx: в сводке формулы — SUMIFS по N/bags, вес = Bags×4',
      /^SUMIFS\(\$F\$\d+:\$F\$\d+,\$G\$\d+:\$G\$\d+,"Collected",\$I\$\d+:\$I\$\d+,I\d+\)$/.test(em.f(shR, 7)) &&
        em.f(shR, 8) === `G${shR}*4` &&
        em.f(totR, 8) === `SUM(H3:H${totR - 1})`,
      [em.f(shR, 7), em.f(shR, 8), em.f(totR, 8)].join(' · '),
    );
    ok('xlsx: адрес с мешками не подсвечен', !em.fill(em.grid.findIndex((r) => r === rowOf(em.grid, '1 Email Street')), 6));
    const wa = await readX('partner_whatsapp');
    ok('xlsx: без отметки — число из заявки (8)', rowOf(wa.grid, '3 Whatsapp Road')?.[6] === 8, JSON.stringify(rowOf(wa.grid, '3 Whatsapp Road')));
    const kw = rowOf(wa.grid, 'Kidney Wales');
    ok('xlsx: Kidney Wales — 8 мешков, 32 кг', kw?.[7] === 8 && kw?.[8] === 32, JSON.stringify(kw));
    const mi = await readX('missing');
    const miR = mi.grid.findIndex((r) => r === rowOf(mi.grid, '4 Missing Lane'));
    ok('xlsx: нет ни отметки, ни заявки — пусто', mi.grid[miR]?.[6] == null, JSON.stringify(mi.grid[miR]));
    ok('xlsx: пустые мешки у сделанного подсвечены', mi.fill(miR, 6) === 'FFFFC000', String(mi.fill(miR, 6)));
    ok('xlsx: без мешков — 0 кг в сводке', rowOf(mi.grid.slice(0, miR), 'Total')?.slice(7, 9).join('|') === '0|0', JSON.stringify(rowOf(mi.grid.slice(0, miR), 'Total')));
    const files = [];
    page.on('download', (d) => files.push(d.suggestedFilename()));
    await page.click('button[onclick="monthAllXlsx()"]');
    await page.waitForTimeout(5000);
    ok('xlsx: «по всем категориям» — 4 файла, включая SUBNEX', files.length === 4 && files.some((f) => /SUBNEX/i.test(f)), files.join(','));
  } else console.log('skip Excel: нет exceljs (EXCELJS=путь)');
  ok('ru: ошибок в консоли нет', errors.length === 0, errors.join(' | '));
  await page.close();
}
{
  const { page, errors } = await open('en');
  const t = await page.textContent('#rp-month');
  ok(
    'en: подписи по-английски',
    /Addresses done this month/.test(t) &&
      /Month summary/.test(await page.innerText('section[data-page="reports"]')) &&
      /Weight \(kg\)/.test(t),
    t.slice(0, 200),
  );
  ok('en: на вкладке нет кириллицы', !/[А-Яа-яЁё]/.test(t), t.match(/.{20}[А-Яа-яЁё].{20}/)?.[0]);
  ok('en: ошибок в консоли нет', errors.length === 0, errors.join(' | '));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  await page.close();
}
await browser.close();
server.close();
console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
