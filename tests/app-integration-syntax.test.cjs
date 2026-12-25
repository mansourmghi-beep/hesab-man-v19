'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('inline application JavaScript parses after integration', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const inlineScripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(inlineScripts.length > 0, 'expected the main inline application script');
  for (const source of inlineScripts) new vm.Script(source, { filename: 'index.html:inline-script' });
});

test('application loads the shared storage modules before its main script', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const atomic = html.indexOf('src/core/atomic-indexeddb.js');
  const migration = html.indexOf('src/core/stock-ledger-migration.js');
  const stockLedger = html.indexOf('src/core/stock-ledger-v21.js');
  const costLayers = html.indexOf('src/core/inventory-cost-layers-v21.js');
  const syncMigration = html.indexOf('src/core/sync-outbox-migration.js');
  const syncOutbox = html.indexOf('src/core/sync-outbox-v21.js');
  const purchase = html.indexOf('src/core/purchase-commit-v21.js');
  const product = html.indexOf('src/core/product-commit-v21.js');
  const sale = html.indexOf('src/core/sale-commit-v21.js');
  const returns = html.indexOf('src/core/return-commit-v21.js');
  const lifecycle = html.indexOf('src/core/invoice-lifecycle-v21.js');
  const partyLedger = html.indexOf('src/core/party-ledger-v21.js');
  const financialLedger = html.indexOf('src/core/financial-ledger-v21.js');
  const storeFinancialReport = html.indexOf('src/core/store-financial-report-v21.js');
  const checkCommit = html.indexOf('src/core/check-commit-v21.js');
  const recordCommit = html.indexOf('src/core/record-commit-v21.js');
  const partyCommit = html.indexOf('src/core/party-commit-v21.js');
  const inline = html.indexOf('<script>');
  assert.ok(atomic >= 0 && migration > atomic && stockLedger > migration && costLayers > stockLedger && syncMigration > costLayers && syncOutbox > syncMigration && purchase > syncOutbox && product > purchase && sale > product && returns > sale && lifecycle > returns && partyLedger > lifecycle && financialLedger > partyLedger && storeFinancialReport > financialLedger && checkCommit > storeFinancialReport && recordCommit > checkCommit && partyCommit > recordCommit && inline > partyCommit);
});

test('v21 app uses the v5 database and the service worker caches its modules', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const sw = fs.readFileSync('sw.js', 'utf8');
  assert.match(html, /const DB_VERSION = 7;/);
  for (const asset of ['atomic-indexeddb.js', 'stock-ledger-migration.js', 'stock-ledger-v21.js', 'inventory-cost-layers-v21.js', 'sync-outbox-migration.js', 'sync-outbox-v21.js', 'purchase-commit-v21.js', 'product-commit-v21.js', 'sale-commit-v21.js', 'return-commit-v21.js', 'invoice-lifecycle-v21.js', 'party-ledger-v21.js', 'financial-ledger-v21.js', 'store-financial-report-v21.js', 'check-commit-v21.js', 'record-commit-v21.js', 'party-commit-v21.js']) {
    assert.ok(sw.includes(asset), 'service worker cache is missing ' + asset);
  }
});

test('v21 backup module loads before the app and replaces destructive legacy import flow', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const sw = fs.readFileSync('sw.js', 'utf8');
  assert.ok(html.includes('src/core/backup-v21.js'));
  assert.ok(sw.includes('backup-v21.js'));
  assert.match(html, /HesabManBackupV21\.exportBackup\(db\)/);
  assert.match(html, /HesabManBackupV21\.restoreBackupAtomic\(db, data\)/);
  assert.match(html, /اطلاعات قبلی دستگاه حفظ شد/);
  assert.doesNotMatch(html, /\/\/ clear and re-import/);
});


test('purchase checkout exposes check and mixed payment flows with complete check dates', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /<select id="purchase-pay-method"[\s\S]*?<option value="check">چک<\/option>/);
  assert.match(html, /<option value="mixed">ترکیبی \(نقدی \+ چک\)<\/option>/);
  assert.match(html, /id="purchase-check-issue"/);
  assert.match(html, /id="purchase-check-due"/);
  assert.match(html, /issueDate:issueJ/);
  assert.match(html, /checkDue:\s*document\.getElementById\('purchase-check-due'\)/);
  assert.match(html, /const method = document\.getElementById\('purchase-pay-method'\)/);
});

test('invoice center exposes four independent invoice lists and keeps purchase lists protected', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /data-page="invoices"/);
  for (const kind of ['sale', 'purchase', 'saleReturn', 'purchaseReturn']) {
    assert.ok(html.includes('id="invoicePanel-' + kind + '"'), 'missing invoice panel ' + kind);
    assert.ok(html.includes('id="invoiceTab-' + kind + '"'), 'missing invoice tab ' + kind);
    assert.ok(html.includes('id="reportInvoices-' + kind + '"'), 'missing invoice list ' + kind);
  }
  assert.match(html, /function setInvoiceTab\(type\)/);
  assert.match(html, /activeInvoiceTab=type/);
  assert.match(html, /\['purchase','purchaseReturn'\]\.includes\(type\)&&purchasePinEnabled&&!purchaseReportsUnlocked/);
  assert.match(html, /function unlockPurchaseReports\(\)[\s\S]*renderInvoiceReport\('purchase'\);renderInvoiceReport\('purchaseReturn'\)/);
  assert.match(html, /let arr=invoices\.filter\(i=>i\.type===type&&\(showVoidedInvoices\|\|!i\.voided\)\)/);
  assert.doesNotMatch(html, /id="reportPurchasesPanel"/);
});

test('historical invoice rows resolve the current product name and stock movement shows resulting stock', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /function invoiceItemDisplayName\(item\)/);
  assert.match(html, /escapeCategoryHtml\(invoiceItemDisplayName\(it\)\)/);
    assert.match(html, /موجودی فعلی:/);
  assert.match(html, /تغییر:/);
});

test('sale-return invoices remain editable but do not expose a void action and explain their account effect',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/inv\.type!=='saleReturn'\?\s*`<button class="btn btn-danger flex-1" onclick="deleteInvoice\(\$\{inv\.id\}\)">ابطال فاکتور<\/button>`\s*:\s*''/);
  assert.match(html,/اثر مالی برگشت: این مبلغ از بدهی مشتری کم می‌شود/);
  assert.match(html,/بازپرداخت وجه نقد فقط با ثبت پرداخت واقعی انجام می‌شود/);
  assert.match(html,/onclick="editInvoice\(\$\{inv\.id\}\)">ویرایش فاکتور/);
});

test('store financial report counts purchase invoices once and displays linked payment details without adding them twice',()=>{
 const html=fs.readFileSync('index.html','utf8');
 const report=fs.readFileSync('src/core/store-financial-report-v21.js','utf8');
 assert.match(html,/id="reportTab-balance"[^>]*>گزارش مالی/);
 assert.match(html,/مبلغ فروش خالص پس از برگشت/);
 assert.match(html,/سود حاصل از همین فروش \(اطلاعی؛ داخل فروش\)/);
 assert.match(html,/جزئیات چک‌ها و اسناد پرداختیِ داخل فاکتورهای خرید/);
 assert.match(html,/مبالغ زیر در مبلغ فاکتور خرید منظور شده‌اند و دوباره به جمع قرمز اضافه نمی‌شوند/);
 assert.match(html,/computeStoreFinancialReport/);
 assert.match(report,/const purchaseGross=purchases\.reduce/);
 assert.match(report,/const purchaseReturnTotal=purchaseReturns\.reduce/);
 assert.match(report,/const netPurchases=purchaseGross-purchaseReturnTotal/);
 assert.match(report,/const independentSupplierPayments=independentDocTotal\+standaloneCheckTotal/);
 assert.match(report,/const totalRed=netPurchases\+expenses\+independentSupplierPayments/);
 assert.match(report,/const net=Number\(sales\|\|0\)-totalRed/);
 assert.match(html,/جمع کل موارد قرمز \(بدون دوباره‌شماری اسناد خرید\)/);
 assert.match(report,/sourceInvoiceId\)===Number\(invoice\.id\)/);
 assert.match(report,/linkedPaymentDetails\.push/);
 assert.doesNotMatch(html,/بیلان دخل‌وخرج/);
});


test('purchase invoice details provide direct linked-check management and protect invoice-linked checks from deletion',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/وابستگی‌ها و سوابق مالی فاکتور[\s\S]*?مشاهده \/ ویرایش چک/);
  assert.match(html,/setCheckStatus\(\$\{ch\.id\},'returned',\$\{inv\.id\}\)/);
  assert.match(html,/setCheckStatus\(id,status,refreshInvoiceId=null\)/);
  assert.match(html,/if\(refreshInvoiceId!=null\)viewInvoice\(Number\(refreshInvoiceId\)\)/);
  assert.match(html,/این چک به فاکتور شماره/);
});


test('invoice edit displays complete invoice and payment details',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/مشخصات کامل فاکتور/);
  assert.match(html,/اقلام فاکتور — نام کالا، تعداد، قیمت واحد و جمع هر ردیف/);
  assert.match(html,/اسناد فعلی فاکتور/);
 assert.match(html,/سوابق روش‌های پرداخت قبلی/);
  assert.match(html,/id="ei-q-/);
});

test('purchase and check-register issue and due dates use a full text keyboard',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/id="purchase-check-issue" type="text"/);
  assert.match(html,/id="purchase-check-due" type="text"/);
  assert.match(html,/id="chk-issue" type="text"/);
  assert.match(html,/id="chk-due" type="text"/);
  assert.doesNotMatch(html,/id="(?:purchase-check-(?:issue|due)|chk-(?:issue|due))" inputmode="numeric"/);
});


test('sales do not offer customer checks or mixed check payments while purchases retain supplier checks',()=>{
 const html=fs.readFileSync('index.html','utf8'),checkCore=fs.readFileSync('src/core/check-commit-v21.js','utf8');
 const saleSelect=html.match(/<select id="sale-pay-method"[\s\S]*?<\/select>/)?.[0]||'';
 const purchaseSelect=html.match(/<select id="purchase-pay-method"[\s\S]*?<\/select>/)?.[0]||'';
 assert.match(saleSelect,/value="cash"/);assert.match(saleSelect,/value="card"/);assert.match(saleSelect,/value="transfer"/);assert.match(saleSelect,/value="credit"/);
 assert.doesNotMatch(saleSelect,/value="check"|value="mixed"/);
 assert.match(purchaseSelect,/value="check"/);assert.match(purchaseSelect,/value="mixed"/);
 assert.match(html,/const paymentMethodOptions=inv\.type==='sale'[\s\S]*?value="credit"[\s\S]*?value="check"[\s\S]*?value="mixed"/);
 assert.match(html,/برای فروش به مشتری فقط نقدی، کارت، کارت‌به‌کارت، حواله یا نسیه مجاز است/);
 assert.match(html,/دریافت چک از مشتری در این برنامه پشتیبانی نمی‌شود/);
 assert.match(html,/دریافت از مشتری فقط با نقدی، کارت، کارت‌به‌کارت یا حواله ثبت می‌شود/);
 assert.match(html,/const methodOptions=party\.type==='customer'[\s\S]*?value="transfer"[\s\S]*?value="check"/);
 assert.match(html,/ثبت چک برای مشتری در این برنامه پشتیبانی نمی‌شود/);
 assert.match(checkCore,/if\(checkId==null&&party\?\.type==='customer'\)/);
 assert.match(html,/سند چک قدیمی مشتری از این مسیر قابل تبدیل نیست/);
 assert.match(html,/id="ei-payment-change"/);
 assert.match(html,/replacement\.paymentPlan=\{method,entries/);
 assert.match(html,/toggleInvoiceEditPaymentDetails/);
 assert.match(html,/اسناد قبلی حذف نمی‌شوند/);
});

test('invoice payment replacement archives prior documents and preserves check audit history',()=>{
 const core=fs.readFileSync('src/core/invoice-lifecycle-v21.js','utf8');
 assert.match(core,/voidReason:'invoice-payment-method-changed'/);
 assert.match(core,/replacedByOperationId:operationId/);
 assert.match(core,/payment-reclassified/);
 assert.match(core,/activeLinkedChecks\.some\(ch=>!ch\|\|ch\.status!=='returned'\)/);
 assert.match(core,/payment-create/);
});


test('purchase invoice void removes linked financial documents and checks from active registers',()=>{
 const html=fs.readFileSync('index.html','utf8');
 const core=fs.readFileSync('src/core/invoice-lifecycle-v21.js','utf8');
 assert.match(html,/اسناد مالی و چک‌های مرتبط از گردش فعال خارج می‌شوند/);
 assert.match(core,/old\.type==='purchase'\?'purchase-invoice-voided':'sale-invoice-voided'/);
 assert.match(core,/payment-voided-with-invoice/);
 assert.match(core,/check-delete-with-invoice/);
 assert.match(core,/refund-voided-with-invoice/);
 assert.match(core,/const cascadeReturns=kind==='void'&&old\.type==='sale'\?linkedReturns:\[\]/,'sale void must cascade linked return documents');
 assert.match(core,/source-sale-voided/);
 assert.doesNotMatch(core,/kind==='void'&&old\.type==='sale'&&\(pendingCheck/,'sale void no longer requires refund or check settlement');
});
test('purchase PIN can be manually disabled without disabling the main app password or item-cost privacy PIN',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/PURCHASE_PIN_ENABLED_KEY/);
 assert.match(html,/data-page="settings"/);
 assert.match(html,/id="page-settings"/);
 assert.match(html,/function togglePurchasePinSetting\(\)[\s\S]*requirePrivacyPin\('برای روشن یا خاموش کردن قفل خرید/);
 assert.match(html,/if\(!purchasePinEnabled\)\{done\(\);return;\}/);
 assert.match(html,/if\(\(name==='purchase'\)\&\&purchasePinEnabled/);
 assert.match(html,/function unlockProductBuyPrice\(\)[\s\S]*requirePrivacyPin/);
 assert.match(html,/function unlockProductBuyPrice\(\)[\s\S]*if\(!purchasePinEnabled\)\{reveal\(\);return;\}/);
 assert.match(html,/function unlockInventoryValues\(\)[\s\S]*if\(!purchasePinEnabled\)\{reveal\(\);return;\}/);
 assert.match(html,/if\(purchasePinEnabled\)\{document\.getElementById\('purchaseCartBar'\)[\s\S]*lockProductBuyPrice\(\);lockInventoryValues\(\);\}/);
});
test('purchase invoice number and total amount are explicitly visible in the invoice center',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/i\.type==='purchase'\?' · شماره '\+\(i\.invoiceNumber\|\|i\.id\)/);
 assert.match(html,/مبلغ فاکتور خرید/);
});
test('personal payment and check registers are separate and labeled as personal',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/personalPaymentsList/);
 assert.match(html,/personalChecksList/);
 assert.match(html,/scope:'personal',kind:'personalPayment'/);
 assert.match(html,/scope:'personal',direction:'pay'/);
 assert.match(html,/d\.scope==='personal'/);
 assert.match(html,/x\.scope==='personal'/);
});

test('sales and profit report exposes daily weekly monthly and yearly periods and gates recognition on full settlement',()=>{
 const html=fs.readFileSync('index.html','utf8');
 for(const period of ['day','week','month','year'])assert.match(html,new RegExp('id="profitPeriod-'+period+'"'));
 assert.match(html,/function renderProfitPeriod\(period='day'\)/);
 const totals=html.match(/function periodTotals\(start, end\) \{([\s\S]*?)\n    \}/)?.[1]||'';
 assert.match(totals,/saleIsSettled\(i\)/);
 assert.match(totals,/saleSettlementTimestamp\(i\)/);
 assert.match(totals,/originalInvoiceId/);
});
test('voided invoices are hidden from operational lists but can be shown for audit',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/id="showVoidedInvoices"/);
 assert.match(html,/function toggleVoidedInvoices\(show\)/);
 assert.match(html,/i\.type===type&&\(showVoidedInvoices\|\|!i\.voided\)/);
});
test('stock movement history is independently collapsible and scrollable',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/<details class="card mb-2">[\s\S]*گردش انبار اخیر[\s\S]*id="stockMovementsList"/);
 assert.match(html,/max-height:240px;overflow-y:auto/);
});

test('sales performance enters the report only at full actual settlement and valid returns reduce it',()=>{
 const html=fs.readFileSync('index.html','utf8');
 const scripts=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map(x=>x[1]).filter(x=>x.trim());
 const source=scripts.join('\n');
 const profitStart=source.indexOf('function invoiceProfit(inv) {');
 const settleStart=source.indexOf('function saleIsSettled(i) {');
 const totalsEnd=source.indexOf('\n    let activeReportTab',settleStart);
 const receiptStart=source.indexOf('function isActualReceiptDocument(d){');
 const receiptEnd=source.indexOf('\n    function renderStoreBalance',receiptStart);
 assert.ok(profitStart>=0&&settleStart>profitStart&&totalsEnd>settleStart&&receiptStart>=0&&receiptEnd>receiptStart);
 const context={invoices:[
  {id:1,type:'sale',date:1000,total:600,paidAmount:600,discountAmount:0,items:[{productId:1,qty:3,price:200,costPrice:100}]},
  {id:2,type:'saleReturn',originalInvoiceId:1,date:1600,total:200,profitAmount:100,items:[{productId:1,qty:1,price:200,costPrice:100}]},
  {id:3,type:'sale',date:1200,total:500,paidAmount:200,items:[{productId:1,qty:1,price:500,costPrice:100}]},
  {id:4,type:'sale',date:2000,total:500,paidAmount:500,voided:true,items:[{productId:1,qty:1,price:500,costPrice:100}]}
 ],products:[],checks:[],paymentDocuments:[
  {id:11,invoiceId:1,invoiceType:'sale',method:'cash',amount:300,date:1200},
  {id:12,invoiceId:1,invoiceType:'sale',method:'card',amount:300,date:1500},
  {id:13,invoiceId:3,invoiceType:'sale',method:'cash',amount:200,date:1300}
 ],isLegacyVoidedPurchasePayment:()=>false};
 const sourceBlock=source.slice(profitStart,totalsEnd)+'\n'+source.slice(receiptStart,receiptEnd);
 const inProgress=vm.runInNewContext(sourceBlock+'\nperiodTotals(0,1400)',context);
 assert.deepEqual({sales:inProgress.sales,profit:inProgress.profit},{sales:0,profit:0});
 const settled=vm.runInNewContext(sourceBlock+'\nperiodTotals(1400,2000)',context);
 assert.deepEqual({sales:settled.sales,profit:settled.profit},{sales:400,profit:200});
 const afterSettlement=vm.runInNewContext(sourceBlock+'\nperiodTotals(1500,2000)',context);
 assert.deepEqual({sales:afterSettlement.sales,profit:afterSettlement.profit},{sales:400,profit:200});
});
test('pending customer checks are excluded from actual cash receipts until passed',()=>{
 const html=fs.readFileSync('index.html','utf8');
 const scripts=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map(x=>x[1]).filter(x=>x.trim());
 const source=scripts.join('\n');
 const start=source.indexOf('function isActualReceiptDocument(d){');
 const end=source.indexOf('\n    function renderStoreBalance',start);
 assert.ok(start>=0&&end>start);
 const context={checks:[{id:7,status:'pending'},{id:8,status:'passed'}],invoices:[{id:1,voided:false},{id:2,voided:true}],isLegacyVoidedPurchasePayment:()=>false};
 const result=vm.runInNewContext(source.slice(start,end)+'\n['+
  'isActualReceiptDocument({invoiceId:1,invoiceType:"sale",method:"cash",amount:10}),'+
  'isActualReceiptDocument({invoiceId:1,invoiceType:"sale",method:"check",checkId:7,amount:20}),'+
  'isActualReceiptDocument({invoiceId:1,invoiceType:"sale",method:"check",checkId:8,amount:30}),'+
  'isActualReceiptDocument({invoiceId:2,invoiceType:"sale",method:"cash",amount:40})'+
  ']',context);
 assert.deepEqual(Array.from(result),[true,false,true,false]);
});

test('actual purchase-cost layers drive purchases, sales, returns, edits, and voids',()=>{
 const purchase=fs.readFileSync('src/core/purchase-commit-v21.js','utf8'),sale=fs.readFileSync('src/core/sale-commit-v21.js','utf8'),ret=fs.readFileSync('src/core/return-commit-v21.js','utf8'),life=fs.readFileSync('src/core/invoice-lifecycle-v21.js','utf8'),product=fs.readFileSync('src/core/product-commit-v21.js','utf8'),html=fs.readFileSync('index.html','utf8');
 assert.match(purchase,/addIncomingStock/);assert.match(purchase,/costLayerId/);
 assert.match(sale,/allocateCheapest/);assert.match(sale,/costAllocations/);
 assert.match(ret,/buildSaleReturnAllocations/);assert.match(ret,/buildPurchaseReturnAllocations/);
 assert.match(life,/applyInvoiceLifecycleCostLayers/);
 assert.match(product,/addIncomingStock/);
 assert.match(html,/ارزان‌ترین بهای خرید مصرف می‌شود/);
 assert.doesNotMatch(html,/میانگین موزون متحرک بهای خرید/);
});



test('offline camera barcode engine is bundled locally and cached for offline use',()=>{
 const html=fs.readFileSync('index.html','utf8');
 const sw=fs.readFileSync('sw.js','utf8');
 const engine=html.indexOf('vendor/html5-qrcode-2.3.9.min.js');
 const main=html.indexOf('<script>');
 assert.ok(engine>=0&&engine<main,'scanner engine must load before the application script');
 assert.match(sw,/hesab-man-v54/);
 assert.ok(sw.includes('./vendor/html5-qrcode-2.3.9.min.js'));
 assert.ok(html.includes("new Html5Qrcode('barcode-scan-reader'"));
 assert.match(html,/formatsToSupport:formats/);
 assert.match(html,/facingMode:'environment'/);
 assert.doesNotMatch(html,/new BarcodeDetector/);
});


test('offline product labels generate stable internal Code 128 and QR identifiers',()=>{
 const html=fs.readFileSync('index.html','utf8'),sw=fs.readFileSync('sw.js','utf8');
 assert.ok(html.indexOf('vendor/JsBarcode.all.min.js')<html.indexOf('<script>'));
 assert.ok(html.indexOf('vendor/qrcode.min.js')<html.indexOf('<script>'));
 assert.match(html,/function nextProductInternalCode\(\)/);
 assert.match(html,/function generateProductInternalCode\(\)/);
 assert.match(html,/format:'CODE128'/);
 assert.match(html,/new QRCode\(/);
 assert.match(html,/const internalCode = String\(document\.getElementById\('p-internal-code'\)/);
 assert.match(html,/p\.internalCode/);
 assert.match(html,/Html5QrcodeSupportedFormats\.QR_CODE/);
 assert.match(sw,/hesab-man-v54/);
 assert.ok(sw.includes('./vendor/JsBarcode.all.min.js')&&sw.includes('./vendor/qrcode.min.js'));
});

test('stock ledger is loaded as the source of truth at startup and cached offline',()=>{
 const html=fs.readFileSync('index.html','utf8'),sw=fs.readFileSync('sw.js','utf8');
 assert.match(html,/src\/core\/stock-ledger-v21\.js/);
 assert.match(html,/ensureLedgerAuthority\(db\)/);
 assert.match(html,/applyLedgerBalances\(products, stockMovements\)/);
 assert.match(html,/ensureCostLayers\(db\)/);
 assert.match(html,/restoreBackupAtomic\(db, data\);\s*await window\.HesabManStockLedgerV21\.ensureLedgerAuthority\(db\);\s*await window\.HesabManInventoryCostLayersV21\.ensureCostLayers\(db\)/);
 assert.match(html,/restoreBackupAtomic\(db, data\);\s*await window\.HesabManStockLedgerV21\.ensureLedgerAuthority\(db\)/);
 assert.match(sw,/hesab-man-v54/);
 assert.match(sw,/stock-ledger-v21\.js/);
 assert.match(sw,/inventory-cost-layers-v21\.js/);
});
