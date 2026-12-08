/* Дымовая проверка обеих страниц в настоящем Chromium с поддельным Supabase.
   Запуск: node _test/smoke.mjs   (нужен пакет playwright и Chromium). */
import { createRequire } from 'module';
import { execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/* playwright берётся из проекта, а если его там нет — из глобальных пакетов npm. */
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

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = '') => {
  cond ? pass++ : fail++;
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : ' ' + extra));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
async function open(file, role) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text());
  });
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    if (/supabase-js|supabase\.min\.js/.test(u)) return route.fulfill({ contentType: 'text/javascript', body: `window.__role='${role}';` + mock });
    if (/bank-holidays/.test(u)) return route.fulfill({ contentType: 'application/json', body: '{"england-and-wales":{"events":[]}}' });
    if (/postcodes\.io/.test(u)) return route.fulfill({ contentType: 'application/json', body: '{"status":200,"result":{"latitude":51.5,"longitude":-3.2}}' });
    if (/nominatim/.test(u)) return route.fulfill({ contentType: 'application/json', body: '[]' });
    return route.fulfill({ status: 204, body: '' }); // leaflet, fonts, pdfmake, tiles — не нужны для проверки
  });
  page.on('dialog', (d) => d.accept());
  // Проверки написаны по русским надписям; интерфейс по умолчанию английский.
  /* Телефон помнит язык в своих настройках (по умолчанию английский) — ставим русский и там. */
  await page.addInitScript(() => { try { localStorage.setItem('subnex_lang', 'ru'); if (!localStorage.getItem('subnexDriver2_local')) localStorage.setItem('subnexDriver2_local', JSON.stringify({ lang: 'ru' })); } catch {} });
  await page.goto(base + file);
  return { page, errors };
}
const calls = (page, kind) => page.evaluate((k) => window.__calls.filter((c) => !k || c.name.startsWith(k)).map((c) => c.name), kind);

/* ---------------- ПУЛЬТ ---------------- */
{
  const { page, errors } = await open('admin.html', 'admin');
  await page.waitForSelector('#main', { state: 'visible', timeout: 15000 });
  await wait(800);
  ok('пульт: вход и главная', await page.isVisible('#dash-stats') && (await page.textContent('#dash-stats')).includes('Сборов на день'));
  ok('пульт: адреса грузятся с окном истории', (await page.evaluate(() => window.__calls.find((c) => c.name === 'addresses.select'))) !== undefined);
  ok('пульт: плитка зоны считает по правилу', (await page.textContent('#dash-stats')).includes('Бристоль'));

  await page.click('#nav button[data-page="requests"]');
  await page.waitForSelector('#req-queue .od-root', { timeout: 15000 });
  await wait(500);
  const queueText = await page.textContent('#req-queue');
  ok('очередь: четыре заявки без даты', /Заявки без даты\s*4/.test(queueText), queueText.slice(0, 200));
  ok('очередь: автопредложение подписано', /Автопредложение/.test(queueText) && /в течение дня/.test(queueText) && /закроется через/.test(queueText), queueText.slice(0, 400));
  ok('очередь: автоподбор выключен — подсказка', /Автоподбор выключен/.test(queueText));
  ok('очередь: +44 (0) номер принят как мобильный', !(await page.evaluate(() => [...document.querySelectorAll('#req-queue td.od-phone')].some((td) => td.textContent.includes('900003') && td.textContent.includes('SMS не уйдёт')))));
  ok('очередь: стационарный помечен', await page.evaluate(() => [...document.querySelectorAll('#req-queue td.od-phone')].some((td) => td.textContent.includes('01873') && td.textContent.includes('SMS не уйдёт'))));

  await page.check('#od-all');
  await wait(300);
  await page.click('#req-queue [data-action="calculate"]');
  await page.waitForFunction(() => document.querySelector('#req-queue [data-action="reserve"]'), null, { timeout: 20000 });
  await wait(300);
  const planText = await page.textContent('#req-queue');
  ok('план: посчитан', /Предложенный план/.test(planText));
  ok('план: распределено 3 из 3', /Распределено\s*3\s*из 3/.test(planText.replace(/\s+/g, ' ')), planText.slice(0, 300));
  const roadCalls = (await calls(page, 'subnex-routing.matrix')).length;
  ok('план: дорога считалась параллельно по дням (>1 вызова)', roadCalls > 1, String(roadCalls));

  await page.click('#req-queue [data-action="reserve"]');
  await page.waitForFunction(() => /Предложения сохранены/.test(document.querySelector('#req-queue .od-notice')?.textContent || ''), null, { timeout: 15000 });
  await wait(300);
  ok('план: сохранено → день занят у заявок', (await page.$$eval('#req-queue .od-sb-ok b', (els) => els.filter((b) => /занят/.test(b.textContent)).length)) === 3);
  ok('план: кнопка отправки активна', !(await page.isDisabled('#req-queue [data-action="sendall"]')));

  await page.click('#req-queue [data-action="sendall"]');
  await page.waitForSelector('#req-queue .od-dialog', { timeout: 5000 });
  const dlg = await page.textContent('#req-queue .od-dialog');
  ok('отправка: диалог с SMS и пропуском стационарного', /уйдёт SMS/.test(dlg) && /Пропустим 1/.test(dlg), dlg.slice(0, 300));
  await page.check('#od-send-agree');
  await page.click('#req-queue .od-dialog-save');
  await page.waitForFunction(() => /отправлено/.test(document.querySelector('#req-queue .od-notice')?.textContent || ''), null, { timeout: 15000 });
  ok('отправка: SMS ушли', (await calls(page, 'subnex-sms.send')).length >= 2, String((await calls(page, 'subnex-sms.send')).length));
  /* По умолчанию клиенту обещается день (шаблон day-v1); wrc-v1 — только для точного получасового окна. */
  ok('отправка: шаблон day-v1 и expected_source', await page.evaluate(() => window.__calls.filter((c) => c.name === 'subnex-sms.send').every((c) => c.data.template === 'day-v1' && c.data.expected_source)));

  await page.click('#nav button[data-page="day"]');
  await page.waitForFunction(() => document.querySelectorAll('#day-tl .tl-row').length > 0, null, { timeout: 15000 });
  const tl = await page.textContent('#day-tl');
  ok('день: таймлайн с выездом и складом', /Выезд/.test(tl) && /Склад/.test(tl));
  ok('день: прибытия рассчитаны', /≈/.test(tl));

  await page.click('#nav button[data-page="chat"]');
  await page.waitForSelector('#chat-host .oc-list button', { timeout: 15000 });
  ok('переписка: список загружен', (await page.textContent('#chat-host .oc-list')).includes('+447700900003'));
  const before = (await calls(page, 'subnex-sms.list')).length;
  await page.click('#nav button[data-page="today"]');
  await wait(9000);
  const after = (await calls(page, 'subnex-sms.list')).length;
  ok('переписка: опрос остановлен на другой странице', after === before, `${before} → ${after}`);
  await page.click('#nav button[data-page="chat"]');
  await wait(500);
  ok('переписка: при возврате обновилась', (await calls(page, 'subnex-sms.list')).length > after);

  await page.click('#nav button[data-page="requests"]');
  await page.click('#req-tabs button[data-sub="all"]');
  await wait(300);
  await page.click('#addr-tbody tr.tap >> nth=0');
  await page.waitForSelector('#m-addr-bg.show');
  ok('карточка: дата заблокирована', await page.isDisabled('#ma-date'));
  await page.fill('#ma-note', 'knock loudly');
  await page.click('#ma-save');
  await wait(600);
  const upd = await page.evaluate(() => window.__calls.filter((c) => c.name === 'addresses.update').pop());
  ok('карточка: пишет только свои поля (без date/status/kind)', upd && !('date' in upd.data) && !('kind' in upd.data) && !('status' in upd.data) && upd.data.note === 'knock loudly', JSON.stringify(upd?.data));

  await page.click('#nav button[data-page="reports"]');
  await wait(500);
  ok('отчёты: Excel по категориям, вкладки «Партнёрам» нет', (await page.$$('#mo-tiles button[data-mo-xlsx]')).length === 4 && !(await page.$('#rp-charity')));
  await page.click('#rp-tabs button[data-sub="events"]');
  await wait(800);
  ok('отчёты: что случилось', /Выполнено|Запланировано/.test(await page.textContent('#ev-tbody')));

  await page.click('#nav button[data-page="settings"]');
  await page.click('#set-tabs button[data-sub="zones"]');
  await wait(400);
  ok('настройки: зоны', /Бристоль/.test(await page.textContent('#zones-list')));
  /* Автопланировщик: раздел в «Старт и склад», включение сохраняется на сервере. */
  await page.click('#set-tabs button[data-sub="dispatch"]');
  await page.waitForSelector('#set-dispatch .od-root', { timeout: 15000 });
  await wait(400);
  const setText = await page.textContent('#set-dispatch');
  ok('автопланировщик: раздел есть', /Автопланировщик/.test(setText) && /Цель дня: подтверждённых адресов/.test(setText) && /Подтверждают дату, %/.test(setText), setText.slice(0, 300));
  await page.check('#set-dispatch [data-auto="enabled"]');
  await page.click('#set-dispatch [data-action="save-auto"]');
  await page.waitForFunction(() => /Автопланировщик включён/.test(document.querySelector('#set-dispatch .od-notice')?.textContent || ''), null, { timeout: 15000 });
  const saved = await page.evaluate(() => window.__calls.filter((c) => c.name === 'subnex_dispatch.save_auto_plan'));
  ok('автопланировщик: сохранён на сервере', saved.length === 1 && saved[0].data.config.enabled === true && saved[0].data.config.day_capacity === 40 && saved[0].data.config.day_target === 30 && saved[0].data.config.confirm_rate_pct === 80, JSON.stringify(saved[0]?.data));
  await page.click('#nav button[data-page="requests"]');
  await page.click('#req-tabs button[data-sub="queue"]');
  await wait(300);
  await page.click('#req-queue [data-action="refresh"]');
  await wait(600);
  ok('очередь: автоподбор включён — строка статуса', /Автоподбор включён/.test(await page.textContent('#req-queue')), (await page.textContent('#req-queue')).slice(0, 300));
  ok('пульт: без ошибок в консоли', errors.length === 0, errors.join(' | '));
  await page.close();
}

/* ---------------- ТЕЛЕФОН ---------------- */
{
  const { page, errors } = await open('index.html', 'driver');
  await page.waitForSelector('#v-day.active', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('#day-list .ph-stop').length > 0, null, { timeout: 15000 });
  await wait(1500);
  ok('телефон: сегодняшние остановки', (await page.$$('#day-list .ph-stop')).length === 4);
  ok('телефон: план подгрузился сам', /≈/.test(await page.textContent('#day-list')), await page.textContent('#day-list'));
  ok('телефон: адрес «на день» без времени до старта', /в течение дня/.test(await page.textContent('#day-list')));
  ok('телефон: кнопка старта', await page.isVisible('#btn-start-route') && !(await page.isDisabled('#btn-start-route')));
  ok('телефон: нет кнопки удаления', (await page.$('#btn-del')) === null);
  const addrCalls = await page.evaluate(() => window.__calls.filter((c) => c.name === 'addresses.select').length);
  ok('телефон: адреса грузятся', addrCalls > 0);

  await page.click('#btn-start-route');
  await page.waitForFunction(() => /Маршрут начат/.test(document.querySelector('#dispatch-day-note')?.textContent || ''), null, { timeout: 15000 });
  ok('телефон: маршрут начат', await page.isDisabled('#btn-start-route'));
  const startCalls = await calls(page, 'subnex_dispatch.start');
  ok('телефон: сервер получил start', startCalls.length === 1);
  ok('телефон: после старта — сколько SMS ушло', /окно прибытия: 3/.test(await page.textContent('#dispatch-day-note')), await page.textContent('#dispatch-day-note'));
  ok('телефон: у остановок окно из SMS', (await page.textContent('#day-list')).split('SMS: ').length - 1 === 3, await page.textContent('#day-list'));

  await page.click('#day-list .ph-stop >> nth=0');
  await page.waitForSelector('#v-addr.active');
  ok('телефон: карточка остановки', /Joyce Close|Station Road|Glyncoch/.test(await page.textContent('#ai-text')));
  const isBank = await page.evaluate(() => document.getElementById('bank-sec').style.display !== 'none');
  if (!isBank) {
    ok('телефон: строка «мешков забрали»', await page.isVisible('#bags-got'));
    await page.fill('#bags-got', '7');
    await page.press('#bags-got', 'Enter');
    await wait(400);
    const bg = await page.evaluate(() => window.__calls.filter((c) => c.name === 'addresses.update').pop());
    ok('телефон: мешки записаны', bg && bg.data.bags_collected === 7, JSON.stringify(bg?.data));
    if (process.env.SHOT) await page.locator('#d2d-photo-sec').screenshot({ path: process.env.SHOT });
    await page.click('#result-btns button.ok');
    await wait(500);
    const upd = await page.evaluate(() => window.__calls.filter((c) => c.name === 'addresses.update').pop());
    ok('телефон: результат записан', upd && upd.data.status === 'done', JSON.stringify(upd?.data));
  } else ok('телефон: контейнер открыт (результат пропущен)', true);

  await page.click('#nav-set');
  await page.waitForSelector('#v-set.active');
  ok('телефон: старт и склад с сервера', /NP13 1DF/.test(await page.textContent('#s-points')));
  ok('телефон: нет полей топлива', (await page.$('#s-fuel')) === null);
  await page.selectOption('#s-lang', 'en');
  await page.evaluate(() => saveSettings());
  await wait(300);
  await page.click('#nav-home');
  await wait(300);
  ok('телефон: английский на кнопке старта', /Route started|Start route/.test(await page.textContent('#btn-start-route')), await page.textContent('#btn-start-route'));
  ok('телефон: английский на вкладке архива', /Cancelled/.test(await page.textContent('#tab-cancelled')));
  ok('телефон: без ошибок в консоли', errors.length === 0, errors.join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
