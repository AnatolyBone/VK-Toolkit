import test from 'node:test';
import assert from 'node:assert/strict';
import {DialogRenderer} from '../src/modules/dialogs/renderer.js';
const nodes=new Map();
const query=key=>{if(!nodes.has(key))nodes.set(key,{value:'',checked:false,hidden:false,textContent:''});return nodes.get(key);};
test('wizard permits auto collection even with zero current messages; explicit custom dates do not leak to full export',()=>{
  const collector={peerId:5,collection:{active:false},snapshot:()=>({peerId:5,messages:[]})};
  const r=new DialogRenderer({collector});
  r.wizard={querySelector:query,hidden:true};r.wizardStartButton={disabled:true};
  r.openExportWizard();
  assert.equal(query('[data-period]').value,'all');assert(!r.wizardStartButton.disabled);
  query('[data-period]').value='custom';r.updatePeriodFields();assert(r.wizardStartButton.disabled);
  r.customDates={dateFrom:'2026-11-02',dateTo:'2026-11-01'};r.updatePeriodFields();assert(r.wizardStartButton.disabled);
  r.customDates={dateFrom:'2026-11-01',dateTo:'2026-11-02'};r.updatePeriodFields();assert(!r.wizardStartButton.disabled);
  assert.equal(r.readWizardOptions().dateFrom,'2026-11-01');
  query('[data-period]').value='all';r.updatePeriodFields();assert.equal(r.readWizardOptions().dateFrom,'');
  assert(!r.wizardStartButton.disabled);
  query('[data-period]').value='last7';r.updatePeriodFields();assert(query('[data-date-from]').readOnly);assert(!r.wizardStartButton.disabled);
});
