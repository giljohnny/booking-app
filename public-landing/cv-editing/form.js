const $=id=>document.getElementById(id);
let de=location.hash==='#de', step=1;
const t=(en,ger)=>de?ger:en;
const state={route:'',language:'',targetRole:'',notes:'',colour:'',layout:'',work:'both',currency:'EUR',email:''};
const roles=()=> de?'/de/jobs/':'/roles/';
const fee=()=>state.currency==='CZK'?'250 Kč':t('€10','10 €');
function examples(){
 const pairs=[
  [t('Hospitality','Hotellerie'),
   t('I worked at the front desk of a hotel with 120 rooms. On a typical shift I checked in around 45 guests and was also responsible for training four new receptionists.','Ich war am Empfang eines Hotels mit 120 Zimmern tätig. Pro Schicht habe ich etwa 45 Gäste eingecheckt und war auch für die Einarbeitung von vier neuen Kollegen zuständig.'),
   t('Checked in <mark>about 45 guests per shift</mark> at a 120-room hotel.<br>Trained <mark>four new receptionists</mark>.','In einem Hotel mit 120 Zimmern <mark>rund 45 Gäste pro Schicht</mark> eingecheckt.<br><mark>Vier neue Kollegen</mark> am Empfang eingearbeitet.')],
  [t('Logistics','Logistik'),
   t('We used to have 18 picking errors a week. I introduced a second check on similar items and after six weeks we were down to 7 errors a week.','Wir hatten früher 18 Kommissionierfehler pro Woche. Ich führte bei ähnlichen Artikeln eine zweite Kontrolle ein und nach sechs Wochen waren es noch 7 Fehler pro Woche.'),
   t('Introduced a second check for similar items. Weekly picking errors fell <mark>from 18 to 7 in six weeks</mark>.','Zweitkontrolle für ähnliche Artikel eingeführt. Innerhalb von sechs Wochen sank die Zahl der Kommissionierfehler <mark>von 18 auf 7 pro Woche</mark>.')],
  [t('Retail','Einzelhandel'),
   t('I closed the shop twice a week and had to make sure the money in the till matched the sales report before locking up.','Ich habe zweimal pro Woche den Laden geschlossen und vorher geprüft, ob das Geld in der Kasse mit dem Umsatzbericht übereinstimmte.'),
   t('Reconciled the till with the daily sales report and closed the shop <mark>twice a week</mark>.','<mark>Zweimal pro Woche</mark> den Kassenbestand mit dem Tagesbericht abgeglichen und die Filiale abgeschlossen.')],
  [t('Office administration','Büroorganisation'),
   t('There were six technicians and I looked after their calendars. If a repair took longer, I called the next customers to agree a new time.','Ich habe die Kalender von sechs Technikern betreut. Wenn eine Reparatur länger dauerte, habe ich die nächsten Kunden angerufen und neue Termine vereinbart.'),
   t('Scheduled repair visits for <mark>six technicians</mark> and arranged new appointment times with customers when jobs ran over.','Reparatureinsätze für <mark>sechs Techniker</mark> geplant und bei Verzögerungen telefonisch neue Termine mit Kunden vereinbart.')]
 ];
 $('examples').innerHTML='<h2 id="exampleTitle">'+t('CV editing examples','Beispiele für das Lektorat')+'</h2><div class="pairs">'+pairs.map(([title,before,after])=>
  '<article class="example"><h3>'+title+'</h3><div class="mono">'+t('Before','Vorher')+'</div><p>'+before+'</p><div class="rewrite"><div class="mono">'+t('After','Nachher')+'</div><p>'+after+'</p></div></article>'
 ).join('')+'</div>';
}
function page(){
 $('home').href=de?'/de/':'/';
 $('privacyLabel').textContent=t('Privacy for editing enquiries','Datenschutz für Lektoratsanfragen');
 $('privacyText').textContent=t('GTREC uses your email, optional target role and notes, service choices and eligibility confirmation to answer your request (Art. 6(1)(b) GDPR). Hosting and email providers process the request for delivery. It is separate from recruitment. Records are kept as needed for the enquiry and legal obligations. For access, correction, erasure, restriction or portability, contact gt@gtrec.de. You may complain to a data protection authority.','GTREC nutzt Ihre E-Mail-Adresse, optionale Angaben zu Zielposition und Hinweisen, Ihre Auswahl und Bestätigung zur Beantwortung Ihrer Anfrage (Art. 6 Abs. 1 lit. b DSGVO). Hosting- und E-Mail-Dienstleister übernehmen die Übermittlung. Die Anfrage bleibt getrennt von der Vermittlung. Die Daten bleiben so lange gespeichert, wie es für die Anfrage und gesetzliche Pflichten nötig ist. Für Auskunft, Berichtigung, Löschung, Einschränkung oder Übertragung wenden Sie sich an gt@gtrec.de. Sie können sich bei einer Datenschutzaufsichtsbehörde beschweren.');
 document.documentElement.lang=de?'de':'en';
 $('badge').textContent=t('CV editing','Lektorat');$('language').textContent=t('Deutsch','English');
 $('copy').innerHTML='<div class="mono">'+t('Independent editing service','Unabhängiger Lektoratsservice')+'</div><h1>'+t('CV editing <span>&amp; formatting.</span>','Lebenslauf-Lektorat <span>&amp; Formatierung.</span>')+'</h1><p class="intro">'+t('I’ll proofread your existing CV, tighten the wording and tidy the layout. You’ll receive the edited document by email. No call needed.','Ich korrigiere Ihren vorhandenen Lebenslauf, straffe die Formulierungen und vereinheitliche das Layout. Sie erhalten die überarbeitete Datei per E-Mail. Ein Gespräch ist nicht nötig.')+'</p>';
 examples();
 $('fine').innerHTML='<div><b>'+t('Applying through GTREC?','Bewerbung über GTREC?')+'</b><p>'+t('Applying is always free. If you’re selected for a screening or introductory call, we’ll review your CV together and discuss any edits at no charge.','Ihre Bewerbung ist immer kostenlos. Wenn ich Sie zu einem Erst- oder Kennenlerngespräch einlade, gehen wir Ihren Lebenslauf gemeinsam durch und besprechen mögliche Änderungen kostenlos.')+'</p><a href="'+roles()+'">'+t('View roles','Stellen ansehen')+' →</a></div><div><b>'+t('What the fee covers','Was der Preis umfasst')+'</b><p>'+t('Editing one existing CV only. No career advice, job matching or employer introductions. A purchase has no effect on selection and guarantees neither an interview nor a job.','Nur die Bearbeitung eines vorhandenen Lebenslaufs. Keine Berufsberatung, Stellenvermittlung oder Vorstellung bei Arbeitgebern. Der Kauf hat keinen Einfluss auf die Auswahl und garantiert weder ein Gespräch noch eine Stelle.')+'</p></div>';
 render(false)
}
const work=()=>({both:t('Wording and layout','Text und Layout'),text:t('Wording only','Nur Text'),layout:t('Layout only','Nur Layout')});
const languages=()=>({'':t('Choose a language','Sprache auswählen'),en:t('English','Englisch'),de:t('German','Deutsch'),sq:t('Albanian (Shqip)','Albanisch (Shqip)'),el:t('Greek (Ελληνικά)','Griechisch (Ελληνικά)')});
const styles=()=>[
 ['colour',t('Accent colour','Akzentfarbe'),{mono:t('Black and white','Schwarz-Weiß'),navy:t('Navy blue','Dunkelblau'),green:t('Forest green','Waldgrün'),
   slate:t('Slate grey','Schiefergrau'),
   blue:t('Royal blue','Königsblau'),
   sky:t('Sky blue','Himmelblau'),
   teal:t('Teal','Petrol'),
   sage:t('Sage green','Salbeigrün'),
   wine:t('Burgundy','Bordeauxrot'),
   purple:t('Plum','Pflaume'),
   rose:t('Dusty rose','Altrosa'),
   rust:t('Terracotta','Terrakotta'),
   gold:t('Ochre','Ockergelb'),
   sunset:t('Pink & orange','Pink & Orange'),
   orchid:t('Pink & violet','Pink & Violett'),
   berry:t('Berry & blush','Beere & Rosé'),
   lavender:t('Indigo & lavender','Indigo & Lavendel'),
   marine:t('Navy & sky','Dunkelblau & Himmelblau'),
   lagoon:t('Teal & mint','Petrol & Mint'),
   olive:t('Forest & sage','Waldgrün & Salbei'),
   sand:t('Terracotta & sand','Terrakotta & Sand'),
   honey:t('Charcoal & gold','Anthrazit & Gold'),
   peach:t('Plum & peach','Pflaume & Pfirsich'),
   other:t('Other – specify in notes','Andere – unter Hinweise angeben'),
   keep:t('Keep current colours','Farben beibehalten')}],
 ['layout',t('Layout','Layout'),{single:t('Classic · one column','Klassisch · eine Spalte'),split:t('Two columns with sidebar','Zwei Spalten mit Seitenleiste'),keep:t('Keep current layout','Layout beibehalten')}]
];
function palette(label,choices){
 const options={'':t('No preference','Keine Präferenz'),...choices};
 const buttons=Object.entries(options).map(([key,name])=>{
  const swatch=key && key!=='keep' && key!=='other';
  return '<label title="'+name+'"><input type="radio" name="colour" aria-label="'+name+'" value="'+key+'" '+(state.colour===key?'checked':'')+'><span class="'+(swatch?'chip hue-'+key:'plain')+'">'+(swatch?'':name)+'</span></label>';
 });
 return '<fieldset class="field palette"><legend>'+label+' (optional)</legend><div class="swatches">'+buttons.slice(1,14).join('')+'</div><div class="duo">'+t('Colour pairs','Farbkombinationen')+'</div><div class="swatches">'+buttons.slice(14,-2).join('')+'</div><div class="alternatives">'+buttons[0]+buttons.slice(-2).join('')+'</div></fieldset>';
}
function select(key,label,opts,required=true){
 return '<label class="field">'+label+'<select '+(required?'required ':'')+'name="'+key+'">'+Object.entries(opts).map(([v,n])=>'<option value="'+v+'" '+(state[key]===v?'selected':'')+'>'+n+'</option>').join('')+'</select></label>'
}
function option(v,label,hint){
 return '<label class="option"><input type="radio" name="route" required value="'+v+'" '+(state.route===v?'checked':'')+'><span><b>'+label+'</b><span class="small">'+hint+'</span></span></label>'
}
function render(focus=true){
 const form=$('card');
 let body='',next='',back=step!==1,price='',title='';
 const applicant=step===2&&state.route==='apply';
 if(step===1){
 title=t('Is this service for you?','Passt dieser Service zu Ihnen?');
 body='<p>'+t('Only available if you’re not applying through GTREC or in a GTREC recruitment process.','Nur für Personen, die sich nicht über GTREC bewerben und an keinem GTREC-Auswahlverfahren teilnehmen.')+'</p>'+
 option('edit',t('I only need CV editing','Ich möchte nur ein Lektorat'),t('I’m not applying through GTREC.','Ich bewerbe mich nicht über GTREC.'))+
 option('apply',t('I’m applying through GTREC','Ich bewerbe mich über GTREC'),t('If invited, I’ll get a free CV review during the introductory call.','Bei einer Einladung wird mein Lebenslauf im Erstgespräch kostenlos besprochen.'));
 price='<div class="money">'+t('One CV · fixed fee','Ein Lebenslauf · Festpreis')+'<strong>'+t('€10 <small>or</small> 250 Kč','10 € <small>oder</small> 250 Kč')+'</strong></div>';
 next=t('Continue','Weiter')
 }else if(applicant){
 title=t('Your application is free.','Ihre Bewerbung ist kostenlos.');
 body='<p>'+t('Apply directly. If you’re invited to a screening or introductory call, we’ll review your CV together during the call. Any edits needed for your application are free.','Bewerben Sie sich direkt. Wenn ich Sie zu einem Erst- oder Kennenlerngespräch einlade, besprechen wir dabei Ihren Lebenslauf. Alle für die Bewerbung nötigen Änderungen sind kostenlos.')+'</p>';
 }else if(step===2){
 title=t('Your editing request','Ihr Lektoratswunsch');
 body=select('language',t('Current CV language','Sprache des Lebenslaufs'),languages())+
 '<label class="field">'+t('Target job title(s) (optional)','Angestrebte Position(en) (optional)')+'<input type="text" name="targetRole" maxlength="120" placeholder="'+t('e.g. Hotel receptionist','z. B. Empfangskraft im Hotel')+'"></label>'+
 select('work',t('What should I edit?','Was soll ich bearbeiten?'),work())+
 '<div id="styles" '+(state.work==='text'?'hidden':'')+'>'+styles().map(([key,label,choices])=>key==='colour'?palette(label,choices):select(key,label+' (optional)',{'':t('No preference','Keine Präferenz'),...choices},false)).join('')+'</div>'+
 '<label class="field">'+t('Notes (optional)','Hinweise (optional)')+'<textarea name="notes" rows="3" maxlength="500" placeholder="'+t('Please highlight my experience training new staff.','Bitte betonen Sie meine Erfahrung bei der Einarbeitung neuer Mitarbeitender.')+'"></textarea></label>'+
 select('currency',t('Choose one fixed price','Festpreis auswählen'),{EUR:t('€10 · EUR','10 € · EUR'),CZK:'250 Kč · CZK'})+
 '<label class="field">'+t('Delivery email','E-Mail für die Zusendung')+'<input type="email" name="email" placeholder="name@example.com" maxlength="254" required></label><p>'+t('I’ll reply by email with next steps. Please wait before sharing your CV.','Ich melde mich per E-Mail zum weiteren Ablauf. Bitte senden Sie noch keinen Lebenslauf.')+'</p>';
 next=t('Review request','Anfrage prüfen')
 }else if(step===3){
 title=t('Review your request','Anfrage prüfen');
 body='<dl>'+[[t('CV language','Sprache'),languages()[state.language]],[t('Service','Leistung'),work()[state.work]],['E-Mail',''],[t('Total','Gesamtpreis'),fee()]].map(([k,v],i)=>'<div><dt>'+k+'</dt><dd '+(i===2?'id="recipient"':'')+'>'+v+'</dd></div>').join('')+'</dl><label class="option"><input type="checkbox" name="confirmed" required><span>'+t('I’m not a GTREC applicant or in a GTREC selection process. This request is for independent editing only.','Ich bewerbe mich nicht über GTREC und bin in keinem GTREC-Auswahlverfahren. Ich möchte ausschließlich ein unabhängiges Lektorat.')+'</span></label>';
 next=t('Send enquiry','Anfrage senden')
 }else{
 title=t('Enquiry sent','Anfrage gesendet');
 body='<p>'+t('I’ll reply to the email address you provided to arrange the next steps. You haven’t placed an order or paid anything.','Ich melde mich per E-Mail zum weiteren Ablauf. Sie haben weder eine Bestellung aufgegeben noch etwas bezahlt.')+'</p>';
 next=t('Start again','Neu starten');back=false
 }
 form.innerHTML='<div class="mono">'+(applicant?t('Free recruitment','Kostenlose Bewerbung'):step===4?t('Thank you','Vielen Dank'):t('Step ','Schritt ')+step+' / 3')+'</div><div class="steps">'+[1,2,3].map(i=>'<i class="'+(i<=step||applicant?'on':'')+'"></i>').join('')+'</div><h2 tabindex="-1">'+title+'</h2>'+body+price+'<div class="actions">'+(back?'<button type="button" class="secondary" id="back">'+t('Back','Zurück')+'</button>':'')+(applicant?'<a class="primary" href="'+roles()+'">'+t('View GTREC roles','Stellen ansehen')+'</a>':'<button class="primary">'+next+'</button>')+'</div><p class="note">'+t('Non-binding enquiry · No payment','Unverbindliche Anfrage · Keine Zahlung')+'</p>';
 if($('recipient'))$('recipient').textContent=state.email;
 if(form.elements.targetRole)form.elements.targetRole.value=state.targetRole;
 if(form.elements.notes)form.elements.notes.value=state.notes;
 if($('recipient')) for(const [key,title,choices] of [['targetRole',t('Target role','Zielposition')],...styles(),['notes',t('Notes','Hinweise')]]){
  if(!state[key].trim())continue;
  const row=document.createElement('div');
  const label=document.createElement('dt'), value=document.createElement('dd');
  label.textContent=title;
  value.textContent=choices?choices[state[key]]:state[key].trim();
  if(key==='colour' && !['keep','other'].includes(state.colour)){
   const dot=document.createElement('span');
   dot.className='chip hue-'+state.colour;
   value.prepend(dot);
  }
  value.style.whiteSpace='pre-wrap';
  value.style.overflowWrap='anywhere';
  row.append(label,value);
  $('recipient').parentElement.before(row);
 }
 if(form.elements.email)form.elements.email.value=state.email;
 if(back)$('back').onclick=()=>{step--;render()};
 if(focus) form.querySelector('h2').focus({preventScroll:true});
 if(focus&&innerWidth<=850) form.scrollIntoView({block:'start'});
}
$('card').oninput=e=>{if(Object.hasOwn(state,e.target.name))state[e.target.name]=e.target.value;
 if(e.target.name==='work'){
  $('styles').hidden=state.work==='text';
  if($('styles').hidden){
   state.colour=state.layout='';
   e.target.form.elements.layout.value='';
   $('styles').querySelector('input[value=""]').checked=true;
  }
 }
};
let pending=false;
$('card').onsubmit=async e=>{
 e.preventDefault();
 if(pending)return;
 const form=$('card');
 if(step===3){
  if(state.route!=='edit'||!form.elements.confirmed.checked)return;
  pending=true;
  const btn=form.querySelector('.primary');
  const label=btn.textContent;
  btn.textContent=t('Sending…','Wird gesendet …');
  btn.disabled=$('language').disabled=$('back').disabled=form.elements.confirmed.disabled=true;
  form.querySelector('[role=alert]')?.remove();
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),20000);
  try{
   const token=document.cookie.match(/(?:^|; *)csrf_token=([^;]+)/)?.[1];
   if(!token) throw Error();
   const response=await fetch('/api/cv-editing',{method:'POST',signal:controller.signal,
    headers:{'Content-Type':'application/json','X-CSRF-Token':token},
    body:JSON.stringify({...state,confirmed:true,locale:de?'de':'en'})});
   if(response.status!==204) throw Error();
  }catch{
   const error=document.createElement('p');
   error.setAttribute('role','alert');
   error.textContent=t('Delivery unconfirmed. Email your request directly without attachments. ','Versand nicht bestätigt. Bitte senden Sie Ihre Anfrage ohne Anhang direkt an ');
   const link=document.createElement('a');
   link.textContent='gt@gtrec.de';
   link.href='mailto:gt@gtrec.de?subject=GTREC%20CV%20editing&body='+encodeURIComponent([t('Independent editing only. I am not a GTREC applicant.','Nur Lektorat. Ich bewerbe mich nicht über GTREC.'),languages()[state.language],work()[state.work],fee(),...styles().filter(([key])=>state[key]).map(([key,label,choices])=>label+' – '+choices[state[key]]),state.targetRole.trim(),state.notes.trim(),state.email].join('\n'));
   error.append(link);
   form.append(error);
   return;
  }finally{
   clearTimeout(timer);
   pending=false;
   btn.disabled=$('language').disabled=$('back').disabled=form.elements.confirmed.disabled=false;
   btn.textContent=label;
  }
 }
 if(step>=3) Object.assign(state,{route:'',language:'',targetRole:'',notes:'',colour:'',layout:'',email:'',currency:'EUR',work:'both'});
 step=step===4?1:step+1;
 render();
};
$('language').onclick=()=>{de=!de;page()};

page()
