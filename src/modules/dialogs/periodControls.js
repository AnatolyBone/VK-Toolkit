import {presetDates, resolvePeriod, describePeriod} from './period.js';

// Shared by the extension popup and the isolated panel on the VK page.
export function periodFieldsMarkup() {
  return `<label class="period-label">Период экспорта
    <select data-period aria-label="Период экспорта">
      <option value="all">Вся история переписки</option>
      <option value="custom">Произвольный диапазон дат</option>
      <option value="today">Сегодня</option><option value="yesterday">Вчера</option>
      <option value="last7">Последние 7 дней</option><option value="last30">Последние 30 дней</option><option value="last90">Последние 90 дней</option>
      <option value="thisMonth">Этот месяц</option><option value="lastMonth">Прошлый месяц</option><option value="thisYear">Этот год</option>
      <option value="recent">Последние N сообщений</option>
      <option value="collected">Только уже собранное</option><option value="incremental">Только новые сообщения</option>
    </select>
  </label>
  <div class="period-dates" data-period-dates hidden>
    <label>Дата с<input data-date-from type="date" aria-label="Дата с"></label>
    <label>Дата по<input data-date-to type="date" aria-label="Дата по"></label>
  </div>
  <small data-date-hint hidden>Даты включительно. Одну границу можно оставить пустой.</small>
  <label data-recent-row hidden>Количество сообщений<input data-recent type="number" min="1" max="100000" value="1000"></label>
  <label class="period-undated" data-undated-row hidden><input type="checkbox" data-include-undated> Сохранить без даты отдельно (могут быть вне периода)</label>
  <small data-period-summary aria-live="polite"></small>`;
}

export class PeriodControls {
  constructor(root,onChange = () => {}) {
    this.root=root;
    this.onChange=onChange;
    this.select=root.querySelector('[data-period]');
    this.from=root.querySelector('[data-date-from]');
    this.to=root.querySelector('[data-date-to]');
    this.recent=root.querySelector('[data-recent]');
    this.summary=root.querySelector('[data-period-summary]');
    this.undated=root.querySelector('[data-include-undated]');
    this.undated.addEventListener('change',()=>this.validate());
    this.custom={dateFrom:'',dateTo:''};
    this.touched=false;
    this.select.addEventListener('change',()=> {this.touched=true;this.refreshFields();});
    const handleInput=()=>{
      this.touched=true;
      if(this.select.value==='custom')this.custom={dateFrom:this.from.value,dateTo:this.to.value};
      this.validate();
    };
    for(const input of [this.from,this.to,this.recent]) {
      input.addEventListener('input',handleInput);
      input.addEventListener('change',handleInput);
    }
    this.refreshFields();
  }

  getOptions() {
    const options={rangeMode:this.select.value,recentCount:Number(this.recent.value),dateFrom:this.from.value||'',dateTo:this.to.value||''};
    if(this.undated.checked&&Boolean(options.dateFrom||options.dateTo))options.includeUndated=true;
    return options;
  }
  validate() {
    let scope=null,error=null;
    try {scope=resolvePeriod(this.getOptions());}
    catch(e){error=e.message||String(e);}
    this.summary.textContent=error || describePeriod(scope);
    this.summary.dataset.invalid=error?'true':'false';
    this.onChange(scope,error);
    return {scope,error};
  }
  refreshFields() {
    const mode=this.select.value;
    const preset=presetDates(mode);
    this.root.querySelector('[data-period-dates]').hidden=mode!=='custom'&&!preset;
    this.root.querySelector('[data-date-hint]').hidden=mode!=='custom'&&!preset;
    this.root.querySelector('[data-date-hint]').textContent=mode==='custom'?'Обе даты включительно. Одну можно оставить пустой.':'Обе даты включительно, по местному времени.';
    this.root.querySelector('[data-recent-row]').hidden=mode!=='recent';
    this.root.querySelector('[data-undated-row]').hidden=mode!=='custom'&&!preset;
    this.from.readOnly=this.to.readOnly=mode!=='custom';
    this.from.value=preset?.dateFrom || (mode==='custom'?this.custom.dateFrom:'');
    this.to.value=preset?.dateTo || (mode==='custom'?this.custom.dateTo:'');
    return this.validate();
  }
  setOptions(options,{touched=true}={}) {
    const mode=options.rangeMode||'all';
    if (mode==='custom') this.custom={dateFrom:options.dateFrom||'',dateTo:options.dateTo||''};
    this.select.value=mode;
    if('includeUndated' in options)this.undated.checked=Boolean(options.includeUndated);
    if(options.recentCount!=null)this.recent.value=String(options.recentCount);
    this.touched=touched;
    this.refreshFields();
  }
  setDefault(mode) {if(!this.touched)this.setOptions({rangeMode:mode},{touched:false});}
  setDisabled(disabled) {for(const node of [this.select,this.from,this.to,this.recent,this.undated])node.disabled=disabled;}
}
