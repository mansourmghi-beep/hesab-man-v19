(function(root,factory){
 let atomicApi=root&&root.HesabManAtomicIndexedDB;
 let outboxApi=root&&root.HesabManSyncOutbox;
 let costApi=root&&root.HesabManInventoryCost;
 let stockLedgerApi=root&&root.HesabManStockLedgerV21;
 let costLayersApi=root&&root.HesabManInventoryCostLayersV21;
 if(typeof module==='object'&&module.exports){atomicApi=require('./atomic-indexeddb.js');outboxApi=require('./sync-outbox-v21.js');costApi=require('./inventory-cost-v21.js');stockLedgerApi=require('./stock-ledger-v21.js');costLayersApi=require('./inventory-cost-layers-v21.js');}
 const api=factory(atomicApi,outboxApi,costApi,stockLedgerApi,costLayersApi);
 if(typeof module==='object'&&module.exports) module.exports=api;
 if(root)root.HesabManInvoiceLifecycle=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomicApi,outboxApi,costApi,stockLedgerApi,costLayersApi){
 'use strict';
 const {runAtomic}=atomicApi||{};
 const {enqueue}=outboxApi||{};
 const {invoiceValueByProduct,applyValueDelta,getInventoryValue,getAverageCost}=costApi||{};
 const {balanceForProduct}=stockLedgerApi||{};
 const {applyProductCostFields,applyInvoiceLifecycleCostLayers}=costLayersApi||{};
 function aggregate(items){
  if(!Array.isArray(items)||!items.length)throw new TypeError('Invoice items are required');
  const map=new Map();
  for(const item of items){
   const id=item&&item.productId,qty=Number(item&&item.qty);
   if(id===undefined||id===null||!Number.isFinite(qty)||qty<=0)throw new TypeError('Invalid invoice item');
   map.set(Number(id),(map.get(Number(id))||0)+qty);
  }
  return map;
 }
 function signFor(type){
  if(type==='sale')return -1;
  if(type==='purchase')return 1;
  if(type==='saleReturn')return 1;
  if(type==='purchaseReturn')return -1;
  throw new TypeError('Unsupported invoice type');
 }
 function recognizedTotal(docs,invoice,checks=[]){
  if(!docs.length)return Math.max(0,Number(invoice.paidAmount||0));
  return docs.filter(d=>{
   if(d.voided)return false;
   if(d.method!=='check'&&d.checkId==null)return true;
   const linked=d.checkId==null?null:checks.find(ch=>Number(ch.id)===Number(d.checkId));
   const status=linked?linked.status:(d.checkStatus||d.status);
   if(d.direction==='pay'||d.invoiceType==='purchase')return status!=='returned';
   return status==='paid'||status==='passed';
  }).reduce((sum,d)=>sum+Math.max(0,Number(d.amount)||0),0);
 }
 function paidFromDocs(docs,invoice,checks=[]){
  return Math.min(Math.max(0,Number(invoice.total||0)),recognizedTotal(docs,invoice,checks));
 }
 function lifecycle(db,kind,invoiceId,replacement,operationId){
  if(typeof runAtomic!=='function')return Promise.reject(new Error('Atomic IndexedDB helper unavailable'));
  if(!operationId||typeof operationId!=='string')return Promise.reject(new TypeError('operationId is required'));
  let output={invoiceId,duplicate:false};
  if(typeof enqueue!=='function')return Promise.reject(new Error('Sync outbox helper unavailable'));
  if(!invoiceValueByProduct||!applyValueDelta||!getInventoryValue||!getAverageCost)return Promise.reject(new Error('Inventory cost helper unavailable'));
  if(typeof balanceForProduct!=='function')return Promise.reject(new Error('Stock ledger helper unavailable'));
  if(!applyProductCostFields||!applyInvoiceLifecycleCostLayers)return Promise.reject(new Error('Actual-cost layer helper unavailable'));
  const stores=['products','invoices','stockMovements','inventoryCostLayers','operationReceipts','paymentDocuments','checks','syncQueue'];
  return runAtomic(db,stores,(s,tx)=>{
   const receipt=s.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){output={invoiceId:receipt.result.invoiceId,duplicate:true};return;}
    const req=s.invoices.get(invoiceId);
    req.onsuccess=()=>{
     const old=req.result;
     if(!old||old.voided){tx.abort();return;}
     let sign,before,after;
     try{
      sign=signFor(old.type);
      if(kind==='edit'){
       if(!replacement||replacement.type!==old.type){tx.abort();return;}
       if(['saleReturn','purchaseReturn'].includes(old.type)&&Number(replacement.originalInvoiceId)!==Number(old.originalInvoiceId)){tx.abort();return;}
       before=aggregate(old.items);after=aggregate(replacement.items);
      }else before=aggregate(old.items);
     }catch(_){tx.abort();return;}
     const allReq=s.invoices.getAll();
     allReq.onsuccess=()=>{
      const all=allReq.result;
      const isReturn=['saleReturn','purchaseReturn'].includes(old.type);
      const linkedReturns=all.filter(x=>Number(x.originalInvoiceId)===Number(invoiceId)&&['saleReturn','purchaseReturn'].includes(x.type)&&!x.voided);
      const returned=new Map();
      for(const row of linkedReturns){
       if(kind==='edit'&&Number(row.id)===Number(invoiceId))continue;
       for(const item of(row.items||[]))returned.set(Number(item.productId),(returned.get(Number(item.productId))||0)+Number(item.qty||0));
      }
      const cascadeReturns=kind==='void'&&old.type==='sale'?linkedReturns:[];
      if(kind==='void'&&!isReturn&&linkedReturns.length&&old.type!=='sale'){tx.abort();return;}
      if(!isReturn&&kind==='edit'&&linkedReturns.length){
       // A source invoice must continue to cover every quantity already returned.
       // Otherwise editing the source would leave historical return documents orphaned.
       for(const [productId,returnedQty] of returned){
        if(returnedQty>(after.get(productId)||0)){tx.abort();return;}
       }
      }
      if(isReturn){
       const source=all.find(x=>Number(x.id)===Number(old.originalInvoiceId));
       const expectedSourceType=old.type==='saleReturn'?'sale':'purchase';
       if(!source||source.voided||source.type!==expectedSourceType){tx.abort();return;}
       if(kind==='edit'){
        let sourceQty;
        try{sourceQty=aggregate(source.items);}catch(_){tx.abort();return;}
        const siblingReturns=all.filter(x=>Number(x.originalInvoiceId)===Number(old.originalInvoiceId)&&x.type===old.type&&!x.voided&&Number(x.id)!==Number(invoiceId));
        const alreadyReturned=new Map();
        for(const row of siblingReturns)for(const item of(row.items||[])){
         const productId=Number(item.productId);
         alreadyReturned.set(productId,(alreadyReturned.get(productId)||0)+Number(item.qty||0));
        }
        for(const [id,qty] of after){
         if(qty+(alreadyReturned.get(id)||0)>(sourceQty.get(id)||0)){tx.abort();return;}
        }
       }
      }
      const docsReq=s.paymentDocuments.getAll();
      docsReq.onsuccess=()=>{
       const allDocs=docsReq.result;
       const relatedInvoiceIds=new Set([Number(invoiceId),...cascadeReturns.map(row=>Number(row.id))]);
       const docs=allDocs.filter(d=>relatedInvoiceIds.has(Number(d.invoiceId)));
       const refundDirection=old.type==='purchase'?'receive':'pay';
       const refundDocs=allDocs.filter(d=>d.kind==='invoiceRefund'&&relatedInvoiceIds.has(Number(d.refundForInvoiceId))&&!d.voided&&(d.direction||'pay')===refundDirection);
       const checksReq=s.checks.getAll();
       checksReq.onsuccess=()=>{
       if(kind==='void'&&old.type!=='sale'&&old.type!=='purchase'&&docs.some(d=>!d.voided)){tx.abort();return;}
       const paymentPlan=kind==='edit'?replacement?.paymentPlan:null;
       if(old.type==='sale'&&paymentPlan&&Array.isArray(paymentPlan.entries)&&paymentPlan.entries.some(e=>!['cash','card','card2card','transfer'].includes(String(e.method||'')))){tx.abort();return;}
       if(paymentPlan){
        if(!Array.isArray(paymentPlan.entries)||!['cash','card','card2card','transfer','check','credit','mixed'].includes(paymentPlan.method)){tx.abort();return;}
        if(paymentPlan.entries.some(e=>!['cash','card','card2card','transfer','check'].includes(e.method)||!Number.isFinite(Number(e.amount))||Number(e.amount)<=0)){tx.abort();return;}
        if(old.type==='sale'&&paymentPlan.method==='mixed'&&!paymentPlan.entries.length){tx.abort();return;}
        if(old.type==='sale'&&paymentPlan.entries.reduce((n,e)=>n+Number(e.amount),0)>Number(replacement.total||0)+0.0001){tx.abort();return;}
        if(paymentPlan.entries.some(e=>e.method==='check'&&(!String(e.checkNum||'').trim()||!Number.isFinite(Number(e.issueDate))||!Number.isFinite(Number(e.dueDate))))){tx.abort();return;}
        const activeCheckDocs=docs.filter(d=>!d.voided&&(d.method==='check'||d.checkId!=null));
        const activeLinkedChecks=activeCheckDocs.map(d=>checksReq.result.find(ch=>Number(ch.id)===Number(d.checkId)||Number(ch.paymentDocumentId)===Number(d.id)));
        if(activeLinkedChecks.some(ch=>!ch||ch.status!=='returned')){tx.abort();return;}
       }
       const paid=paidFromDocs(docs,old,checksReq.result);
       if(kind==='edit'&&!paymentPlan&&Number(replacement.total||0)+0.0001<paid){tx.abort();return;}
       const target=kind==='edit'?after:new Map();
       const cascadeItems=cascadeReturns.map(row=>({row,items:aggregate(row.items)}));
       const ids=new Set([...before.keys(),...target.keys(),...cascadeItems.flatMap(x=>[...x.items.keys()])]);
       const deltaMap=new Map([...ids].map(id=>{
        let delta=sign*((target.get(id)||0)-(before.get(id)||0));
        if(kind==='void')for(const linked of cascadeItems)delta-=signFor(linked.row.type)*(linked.items.get(id)||0);
        return [id,delta];
       }));
       const found=new Map();let remaining=ids.size;
       const commit=()=>{
        const ledgerRequest=s.stockMovements.getAll(),layersRequest=s.inventoryCostLayers.getAll();
        let ledgerRows,layers,pendingReads=2;
        const afterLayerReads=()=>{
        if(--pendingReads!==0)return;
        const ledgerStocks=new Map();
        for(const id of ids){
         const p=found.get(id);let balance;
         try{balance=balanceForProduct(ledgerRows,id);}catch(_){tx.abort();return;}
         if(!p||!Number.isFinite(balance)){tx.abort();return;}
         ledgerStocks.set(id,balance);p.stock=balance;
        }
        let layerResult;
        try{
         layerResult=applyInvoiceLifecycleCostLayers({kind,oldInvoice:old,replacement,cascadeReturns,allInvoices:all,layers,operationId});
         if(kind==='edit'&&layerResult.replacementItems){
          replacement={...replacement,items:layerResult.replacementItems};
          if(old.type==='saleReturn'){
           const exactProfit=replacement.items.reduce((sum,line)=>{
            const qty=Number(line.qty||0),cost=line.costTotal!=null?Number(line.costTotal):qty*Number(line.costPrice||0);
            return sum+Number(line.price||0)*qty-cost;
           },0)-Number(replacement.discountAmount||0);
           replacement={...replacement,profitAmount:exactProfit};
          }
         }
        }catch(_){tx.abort();return;}
        for(const [id,delta] of deltaMap){
         const p=found.get(id);
         if(!p||!Number.isFinite(Number(p.stock||0))||Number(p.stock||0)+delta<0){tx.abort();return;}
        }
        const baseRevision=Number.isInteger(old.syncRevision)?old.syncRevision:0;
        const localRevision=baseRevision+1;
        let effectivePaid=paid;
        let invoiceData=replacement;
        if(kind==='edit'&&paymentPlan){
         const {paymentPlan:ignoredPaymentPlan,...cleanReplacement}=replacement;
         invoiceData=cleanReplacement;
         effectivePaid=old.type==='purchase'?Math.min(Number(cleanReplacement.total||0),paymentPlan.entries.reduce((n,e)=>n+Number(e.amount||0),0)):paymentPlan.entries.filter(e=>e.method!=='check').reduce((n,e)=>n+Number(e.amount||0),0);
         if(paymentPlan.method==='credit')effectivePaid=0;
        }
        const updated=kind==='edit'
         ?{...old,...invoiceData,id:invoiceId,type:old.type,paidAmount:effectivePaid,balance:Math.max(0,Number(invoiceData.total||0)-effectivePaid),settled:effectivePaid>=Number(invoiceData.total||0)-0.0001,syncRevision:localRevision}
         :{...old,...(['purchase','sale'].includes(old.type)?{voidedPaidAmount:Number(old.paidAmount||0),paidAmount:0,balance:0,settled:false}:{}),voided:true,voidOperationId:operationId,voidedAt:new Date().toISOString(),syncRevision:localRevision};
        const save=s.invoices.put(updated);
        save.onsuccess=()=>{
         output={invoiceId,duplicate:false};
         for(const [id,delta] of deltaMap){
          if(!delta)continue;
          const p=found.get(id);p.stock=ledgerStocks.get(id)+delta;applyProductCostFields(p,layers,p.stock);s.products.put(p);
          s.stockMovements.add({productId:id,delta,movementType:kind==='edit'?'invoice-edit':'invoice-void',source:'invoice',sourceId:String(invoiceId),operationId,createdAt:new Date().toISOString(),note:kind==='edit'?'Invoice edited; stock delta':'Invoice voided; compensating stock movement'});
         }
         if(kind==='void'&&['purchase','sale'].includes(old.type)){
          // Archive linked payments/refunds and remove linked checks from active registers.
          // A source sale and all of its active returns are voided in this same atomic operation.
          const now=new Date().toISOString();
          for(const linked of cascadeReturns){
           const base=Number.isInteger(linked.syncRevision)?linked.syncRevision:0;
           const archivedReturn={...linked,voided:true,voidReason:'source-sale-voided',voidOperationId:operationId,voidedAt:now,syncRevision:base+1};
           s.invoices.put(archivedReturn);
           enqueue(s.syncQueue,{operationId:operationId+'-void-linked-return-'+linked.id,entityType:'invoice',entityId:Number(linked.id),operationType:'invoice-void-linked-return',baseRevision:base,localRevision:archivedReturn.syncRevision,payload:{...archivedReturn}});
          }
          for(const d of docs.filter(x=>!x.voided)){
           const archived={...d,voided:true,voidReason:old.type==='purchase'?'purchase-invoice-voided':'sale-invoice-voided',voidedAt:now,voidOperationId:operationId,syncRevision:(Number(d.syncRevision)||0)+1};
           s.paymentDocuments.put(archived);
           enqueue(s.syncQueue,{operationId:operationId+'-void-payment-'+d.id,entityType:'paymentDocument',entityId:d.id,operationType:'payment-voided-with-invoice',baseRevision:Number(d.syncRevision)||0,localRevision:archived.syncRevision,payload:{paymentDocument:archived}});
          }
          const linkedChecks=checksReq.result.filter(ch=>
           relatedInvoiceIds.has(Number(ch.invoiceId))||
           docs.some(d=>Number(d.checkId)===Number(ch.id)||Number(ch.paymentDocumentId)===Number(d.id))
          );
          for(const ch of linkedChecks){
           s.checks.delete(Number(ch.id));
           const baseRevision=Number(ch.syncRevision)||0,localRevision=baseRevision+1;
           enqueue(s.syncQueue,{operationId:operationId+'-delete-check-'+ch.id,entityType:'check',entityId:Number(ch.id),operationType:'check-delete-with-invoice',baseRevision,localRevision,payload:{id:Number(ch.id),deleted:true,syncRevision:localRevision,reason:old.type==='purchase'?'purchase-invoice-voided':'sale-invoice-voided'}});
          }
          for(const d of refundDocs){
           const archived={...d,voided:true,voidReason:old.type==='purchase'?'purchase-invoice-voided':'sale-invoice-voided',voidedAt:now,voidOperationId:operationId,syncRevision:(Number(d.syncRevision)||0)+1};
           s.paymentDocuments.put(archived);
           enqueue(s.syncQueue,{operationId:operationId+'-void-refund-'+d.id,entityType:'paymentDocument',entityId:d.id,operationType:'refund-voided-with-invoice',baseRevision:Number(d.syncRevision)||0,localRevision:archived.syncRevision,payload:{paymentDocument:archived}});
          }
         }
         if(kind==='edit'){
          if(paymentPlan){
           const now=new Date().toISOString();
           const changedDocs=docs.filter(d=>!d.voided);
           for(const d of changedDocs){
            const archived={...d,voided:true,voidReason:'invoice-payment-method-changed',reclassificationNote:paymentPlan.note||'',voidedAt:now,replacedByOperationId:operationId};
            s.paymentDocuments.put(archived);
            enqueue(s.syncQueue,{operationId:operationId+'-old-payment-'+d.id,entityType:'paymentDocument',entityId:d.id,operationType:'payment-reclassified',baseRevision:Number.isInteger(d.syncRevision)?d.syncRevision:0,localRevision:(Number.isInteger(d.syncRevision)?d.syncRevision:0)+1,payload:{paymentDocument:archived}});
            const linked=checksReq.result.find(ch=>Number(ch.id)===Number(d.checkId)||Number(ch.paymentDocumentId)===Number(d.id));
            if(linked){const archivedCheck={...linked,voided:true,voidReason:'invoice-payment-method-changed',voidedAt:now,replacedByOperationId:operationId,syncRevision:(Number(linked.syncRevision)||0)+1};s.checks.put(archivedCheck);enqueue(s.syncQueue,{operationId:operationId+'-old-check-'+linked.id,entityType:'check',entityId:linked.id,operationType:'check-reclassified',baseRevision:Number(linked.syncRevision)||0,localRevision:archivedCheck.syncRevision,payload:{check:archivedCheck}});}
           }
           const newDocs=[];
           for(let n=0;n<paymentPlan.entries.length;n++){
            const entry=paymentPlan.entries[n];
            const doc={invoiceId,invoiceType:old.type,direction:old.type==='purchase'?'pay':'receive',partyId:invoiceData.partyId||null,partyName:invoiceData.partyName||'',amount:Number(entry.amount),balance:Math.max(0,Number(invoiceData.total||0)-effectivePaid),method:entry.method,info:entry.info||'',checkNum:entry.checkNum||'',checkDue:entry.dueDateText||'',issueDate:entry.issueDateText||'',date:Number(entry.date||invoiceData.date||Date.now()),jalaliDate:entry.jalaliDate||'',note:entry.note||paymentPlan.note||'تغییر روش پرداخت از ویرایش فاکتور',pendingSettlement:old.type==='sale'&&effectivePaid<Number(invoiceData.total||0)-0.0001,voided:false,createdByOperationId:operationId};
            if(entry.method==='check'){
             const check={amount:doc.amount,partyId:doc.partyId,partyName:doc.partyName,number:String(entry.checkNum||''),issueDate:String(entry.issueDateText||''),dueDate:String(entry.dueDateText||''),date:doc.date,note:doc.note,status:'pending',statusDate:'',direction:doc.direction,invoiceId,invoiceType:old.type};
             const checkAdd=s.checks.add(check);
             checkAdd.onsuccess=()=>{doc.checkId=checkAdd.result;doc.checkStatus='pending';const paymentAdd=s.paymentDocuments.add(doc);paymentAdd.onsuccess=()=>{s.checks.put({...check,id:checkAdd.result,paymentDocumentId:paymentAdd.result});enqueue(s.syncQueue,{operationId:operationId+'-new-check-'+checkAdd.result,entityType:'check',entityId:checkAdd.result,operationType:'check-create',baseRevision:0,localRevision:1,payload:{...check,id:checkAdd.result,paymentDocumentId:paymentAdd.result}});enqueue(s.syncQueue,{operationId:operationId+'-new-payment-'+paymentAdd.result,entityType:'paymentDocument',entityId:paymentAdd.result,operationType:'payment-create',baseRevision:0,localRevision:1,payload:{...doc,id:paymentAdd.result}});};};
             }else{const paymentAdd=s.paymentDocuments.add(doc);paymentAdd.onsuccess=()=>enqueue(s.syncQueue,{operationId:operationId+'-new-payment-'+paymentAdd.result,entityType:'paymentDocument',entityId:paymentAdd.result,operationType:'payment-create',baseRevision:0,localRevision:1,payload:{...doc,id:paymentAdd.result}});}
            }
          }else{
           for(const d of docs){if(d.voided)continue;d.balance=Math.max(0,Number(replacement.total||0)-paid);d.pendingSettlement=old.type==='sale'&&paid<Number(replacement.total||0);d.partyId=replacement.partyId||null;d.partyName=replacement.partyName||'';s.paymentDocuments.put(d);}
          }
         }
         s.operationReceipts.add({operationId,operationType:kind==='edit'?'invoice-edit':'invoice-void',invoiceId,createdAt:new Date().toISOString()});
         for(const layer of layers)s.inventoryCostLayers.put(layer);
         enqueue(s.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,operationType:kind==='edit'?'invoice-edit':'invoice-void',baseRevision,localRevision,payload:{...updated}});
        };
        };
        ledgerRequest.onsuccess=()=>{ledgerRows=ledgerRequest.result||[];afterLayerReads();};
        layersRequest.onsuccess=()=>{layers=layersRequest.result||[];afterLayerReads();};
       };
       if(!ids.size){commit();return;}
       for(const id of ids){const get=s.products.get(id);get.onsuccess=()=>{if(get.result)found.set(id,get.result);if(--remaining===0)commit();};}
      };
       };
      };
     };
    };
  }).then(()=>output);
 }
 function recordInvoiceRefundV21(db,invoiceId,refund,operationId){
  if(!operationId||typeof operationId!=='string')return Promise.reject(new TypeError('operationId is required'));
  if(!refund||!Number.isFinite(Number(refund.amount))||Number(refund.amount)<=0||!['cash','card','card2card','transfer'].includes(refund.method)||!Number.isFinite(Number(refund.date)))return Promise.reject(new TypeError('Invalid invoice refund'));
  let result={invoiceId:Number(invoiceId),duplicate:false};
  return runAtomic(db,['invoices','paymentDocuments','checks','operationReceipts','syncQueue'],s=>{
   const receipt=s.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={...receipt.result,duplicate:true};return;}
    const invReq=s.invoices.get(Number(invoiceId));
    invReq.onsuccess=()=>{
     const inv=invReq.result;
     if(!inv||inv.voided||!['sale','purchase'].includes(inv.type)){s.invoices.transaction.abort();return;}
     const docsReq=s.paymentDocuments.getAll();
     docsReq.onsuccess=()=>{
      const docs=docsReq.result.filter(d=>Number(d.invoiceId)===Number(invoiceId));
      const checksReq=s.checks.getAll();
      checksReq.onsuccess=()=>{
       const pendingCheck=inv.type==='purchase'&&docs.some(d=>{
        if(d.voided||(d.method!=='check'&&d.checkId==null))return false;
        const ch=checksReq.result.find(x=>Number(x.id)===Number(d.checkId));
        return (ch?ch.status:(d.checkStatus||d.status))==='pending';
       });
       const actualPaid=recognizedTotal(docs,inv,checksReq.result);
       const paid=inv.type==='purchase'?actualPaid:Math.min(Math.max(0,Number(inv.total||0)),actualPaid);
       const direction=inv.type==='purchase'?'receive':'pay';
       const allRefundReq=s.paymentDocuments.getAll();
       allRefundReq.onsuccess=()=>{
        const previous=allRefundReq.result.filter(d=>d.kind==='invoiceRefund'&&Number(d.refundForInvoiceId)===Number(invoiceId)&&!d.voided&&(d.direction||'pay')===direction).reduce((sum,d)=>sum+Math.max(0,Number(d.amount)||0),0);
        const amount=Number(refund.amount);
        if(pendingCheck||previous+amount>paid+0.0001){s.invoices.transaction.abort();return;}
        const doc={kind:'invoiceRefund',direction,refundForInvoiceId:Number(invoiceId),partyId:inv.partyId==null?null:Number(inv.partyId),partyName:inv.partyName||'',amount,method:refund.method,date:Number(refund.date),jalaliDate:refund.jalaliDate||'',info:refund.info||'',note:refund.note||'',voided:false,operationId};
        const refundId='refund-'+operationId;
        const saved={...doc,id:refundId};
        const add=s.paymentDocuments.add(saved);
        add.onsuccess=()=>{
         s.operationReceipts.add({operationId,invoiceId:Number(invoiceId),refundId,operationType:'invoice-refund',createdAt:new Date().toISOString()});
         enqueue(s.syncQueue,{operationId,entityType:'paymentDocument',entityId:refundId,operationType:'invoice-refund',baseRevision:0,localRevision:1,payload:{paymentDocument:saved}});
         result={invoiceId:Number(invoiceId),refundId,amount,duplicate:false};
        };
       };
      };
     };
    };
   };
  }).then(()=>result);
 }
 function editInvoiceV21(db,id,replacement,operationId){return lifecycle(db,'edit',id,replacement,operationId);}
 function voidInvoiceV21(db,id,operationId){return lifecycle(db,'void',id,null,operationId);}
 return {editInvoiceV21,voidInvoiceV21,recordInvoiceRefundV21};
});
