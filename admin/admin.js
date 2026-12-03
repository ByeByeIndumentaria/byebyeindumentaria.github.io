'use strict';
const $=id=>document.getElementById(id), api=window.CatalogAPI, model=window.CatalogModel, imageOptimizer=window.CatalogImageOptimizer;
const preview=new URLSearchParams(location.search).has('preview');
const clone=value=>JSON.parse(JSON.stringify(value));
const asset=src=>src?new URL(src, new URL('../',location.href)).href:'';
let seed, modelImagesByProductId={}, records=new Map(), editing=null, editingId=null, version=0, dirty=false, busy=false, uploads=0;
let pendingPhotos=new Map(), currentGroup=0, savedPackaging=new Map(), galleryDirty=false;
let collections=new Map(), editingCollectionId=null, collectionVersion=0, collectionBusy=false;
let photoMaintenanceBusy=false, historyBusy=false;
let showArchived=false, archiveBusy=false;
const cardImageObserver='IntersectionObserver' in window?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){loadCardImage(entry.target);cardImageObserver.unobserve(entry.target);}},{rootMargin:'800px 0px'}):null;
const legacyPreorders=new Set(['verano-2027','produccion-invierno-2027','sweaters-2027','hoodies-2027']);
function el(tag,text,className){const e=document.createElement(tag);if(text!=null)e.textContent=text;if(className)e.className=className;return e;}
function ensurePriceFields(){if(!$('product-price')){const label=el('label','Precio público'),input=el('input'),help=el('small','Sólo se verá si activás “Mostrar precios” en Diseño.');input.id='product-price';input.type='number';input.min='0';input.step='0.01';input.placeholder='Opcional';label.append(input,help);$('code').closest('label').after(label);}if(!$('option-price')){const label=el('label','Precio de esta opción'),input=el('input');input.id='option-price';input.type='number';input.min='0';input.step='0.01';input.placeholder='Usar precio general';label.append(input);$('option-name').closest('label').after(label);}}
function ensureVideoField(){if($('product-video'))return;const label=el('label','Video de la prenda'),input=el('input'),help=el('small','Enlace https a un video MP4 o WebM. Dejalo vacío para no mostrarlo.');input.id='product-video';input.type='url';input.placeholder='https://…/video.mp4';label.className='wide';label.append(input,help);$('description').closest('label').before(label);}
function ensureRelatedProductsField(){if($('related-products'))return;const label=el('label','Productos relacionados'),select=el('select'),help=el('small','Opcional. Mantené Cmd o Ctrl para elegir más de uno. Se muestran cuando el modo manual está activo en Diseño.');select.id='related-products';select.multiple=true;select.size=7;label.className='wide';label.append(select,help);$('description').closest('label').after(label);}
function renderRelatedProductOptions(selected=[]){const select=$('related-products');if(!select)return;const chosen=new Set((selected||[]).map(Number));select.replaceChildren();for(const [id,row]of [...records.entries()].filter(([id,row])=>Number(id)!==Number(editingId)&&!row.payload?.archived&&!row.payload?.isHidden).sort((a,b)=>String(a[1].payload?.name||'').localeCompare(String(b[1].payload?.name||''),'es'))){const option=new Option(`${row.payload.name}${row.payload.orderNumber?' · '+row.payload.orderNumber:''}`,String(id));option.selected=chosen.has(Number(id));select.append(option);}}
function notice(text){$('notice').textContent=text;}
function message(error){$('save-status').textContent=error.message||String(error);}
function group(){return editing.purchaseOptions?.length?editing.purchaseOptions[currentGroup]:editing;}
function inferredPackingType(value=''){return /POR COLOR|SOLID COLOR/i.test(value)?'single-color':'mixed-colors';}
function optionLabel(type){return type==='single-color'?'Caja por color':'Surtido de colores';}
function normalizeOption(option,index){
  option.id||=model.optionId(option.label||`opcion-${index+1}`,editing.purchaseOptions?.map(item=>item.id).filter(Boolean)||[]);
  option.label||=optionLabel(inferredPackingType(option.sourcePacking));
  option.packingType||=inferredPackingType(option.sourcePacking||option.label);
  option.sourcePacking||=model.packingLabel(option.packingType);
  option.colors||=clone(editing.colors||[]);option.sizes||=[];
  option.packaging&&=clone(option.packaging);
  return option;
}
function colorIsInStock(color){return !(editing.outOfStockColors||[]).some(item=>model.normalize(item)===model.normalize(color));}
function sizeIsInStock(color,size){const entry=Object.entries(editing.outOfStockVariants||{}).find(([name])=>model.normalize(name)===model.normalize(color));return !entry?.[1]?.some(item=>model.normalize(item)===model.normalize(size));}
function setSizeStock(color,size,inStock){
  editing.outOfStockVariants||={};const match=Object.keys(editing.outOfStockVariants).find(name=>model.normalize(name)===model.normalize(color)),key=match||color,current=(editing.outOfStockVariants[key]||[]).filter(item=>model.normalize(item)!==model.normalize(size));
  if(inStock){if(current.length)editing.outOfStockVariants[key]=current;else delete editing.outOfStockVariants[key];}else editing.outOfStockVariants[key]=[...current,size];
  dirty=true;
}
function setColorStock(color,inStock){
  const current=(editing.outOfStockColors||[]).filter(item=>model.normalize(item)!==model.normalize(color));
  editing.outOfStockColors=inStock?current:[...current,color];dirty=true;renderColors();renderCurve();
}
function syncColorAcrossOptions(color,remove=false){
  for(const option of editing.purchaseOptions||[]){
    option.colors||=[];
    if(remove){option.colors=option.colors.filter(item=>model.normalize(item)!==model.normalize(color));if(option.packaging)option.packaging.rows=option.packaging.rows.filter(row=>model.normalize(row.color)!==model.normalize(color));continue;}
    if(!option.colors.some(item=>model.normalize(item)===model.normalize(color)))option.colors.push(color);
    if(option.packaging&&!option.packaging.rows.some(row=>model.normalize(row.color)===model.normalize(color)))option.packaging.rows.push({color,sizePieces:Object.fromEntries((option.sizes||[]).map(size=>[size,null]))});
  }
}
function setOptionColor(color,selected){
  const option=group(),key=model.normalize(color),current=option.colors||[];
  if(!selected&&current.length<=1){message(new Error('Cada opción de compra necesita al menos un color.'));renderOptionColors();return;}
  option.colors=selected
    ? editing.colors.filter(productColor=>current.some(item=>model.normalize(item)===model.normalize(productColor))||model.normalize(productColor)===key)
    : current.filter(item=>model.normalize(item)!==key);
  if(option.packaging){
    if(selected&&!option.packaging.rows.some(row=>model.normalize(row.color)===key))option.packaging.rows.push({color,sizePieces:Object.fromEntries((option.sizes||[]).map(size=>[size,null]))});
    if(!selected)option.packaging.rows=option.packaging.rows.filter(row=>model.normalize(row.color)!==key);
  }
  galleryDirty=true;dirty=true;$('save-status').textContent='';renderOptionColors();renderCurve();
}
function renderOptionColors(){
  const list=$('option-colors');if(!list)return;list.replaceChildren();
  if(!editing.purchaseOptions?.length)return;
  const selected=new Set((group().colors||[]).map(model.normalize));
  for(const color of editing.colors){const label=el('label',null,'option-color-choice'),input=el('input');input.type='checkbox';input.checked=selected.has(model.normalize(color));input.onchange=()=>setOptionColor(color,input.checked);label.append(input,document.createTextNode(color));list.append(label);}
}
function refreshOptionEditor(){
  const multiple=!!editing.purchaseOptions?.length;$('purchase-mode').value=multiple?'multiple':'single';$('purchase-options-editor').hidden=!multiple;$('variants-note').hidden=!multiple;
  $('packing-type').value=group().packingType||inferredPackingType(group().sourcePacking);
  if(!multiple)return;
  editing.purchaseOptions.forEach(normalizeOption);currentGroup=Math.min(currentGroup,editing.purchaseOptions.length-1);
  selectOptions($('option'),editing.purchaseOptions.map((option,index)=>[String(index),option.label]));$('option').value=String(currentGroup);
  const current=group();$('option-name').value=current.label;$('option-price').value=current.price!=null&&Number.isFinite(Number(current.price))?current.price:'';$('packing-type').value=current.packingType;$('remove-option').disabled=editing.purchaseOptions.length<=2;const imageSelect=$('option-image-product');imageSelect.replaceChildren(new Option('Usar sus propias fotos',''));for(const row of [...records.values()].filter(row=>Number(row.id)!==Number(editingId)&&!row.payload?.archived).sort((a,b)=>String(a.payload?.name||'').localeCompare(String(b.payload?.name||''),'es'))){const option=new Option(`${row.payload.name}${row.payload.orderNumber?' · '+row.payload.orderNumber:''}`,String(row.id));imageSelect.append(option);}imageSelect.value=current.imageProductId?String(current.imageProductId):'';renderOptionColors();
}
function makeOption(source,type,label){
  const taken=(editing.purchaseOptions||[]).map(option=>option.id),option=clone(source);
  option.label=label;option.id=model.optionId(label,taken);option.packingType=type;option.sourcePacking=model.packingLabel(type);option.colors=clone(editing.colors);option.gallery=clone(editing.gallery||{sources:[],colorGalleryIndexByNormalizedColor:{}});
  if(option.packaging)option.packaging.rows=(editing.colors||[]).map(color=>clone(option.packaging.rows.find(row=>model.normalize(row.color)===model.normalize(color))||{color,sizePieces:Object.fromEntries((option.sizes||[]).map(size=>[size,null]))}));
  return option;
}
function enableMultipleOptions(){
  const base=clone(editing),firstType=editing.packingType||inferredPackingType(editing.sourcePacking),secondType=firstType==='single-color'?'mixed-colors':'single-color';
  delete base.purchaseOptions;const first=makeOption(base,firstType,editing.sourcePacking||optionLabel(firstType)),second=makeOption(base,secondType,optionLabel(secondType));
  editing.purchaseOptions=[first,second];currentGroup=0;dirty=true;refreshOptionEditor();renderCurve();
}
function disableMultipleOptions(){
  const selected=clone(group());editing.sizes=selected.sizes||[];editing.packaging=selected.packaging;editing.sourcePacking=selected.sourcePacking;editing.packingType=selected.packingType;delete editing.purchaseOptions;currentGroup=0;dirty=true;refreshOptionEditor();renderCurve();
}
function selectOptions(select,values){select.replaceChildren(...values.map(([value,label])=>{const o=el('option',label);o.value=value;return o;}));}
function parseProductCategories(value){const categories=value.split(',').map(item=>item.trim()).filter(Boolean),unique=[];for(const category of categories)if(!unique.some(item=>model.normalize(item)===model.normalize(category)))unique.push(category);if(!unique.length)throw new Error('Ingresá al menos un tipo de prenda.');if(unique.some(category=>category.length>60||/[<>"`]/.test(category)))throw new Error('Los tipos de prenda no pueden superar 60 caracteres ni incluir signos especiales.');return unique;}
function galleryFor(p){return p.gallery||{sources:[],colorGalleryIndexByNormalizedColor:{}};}
function photoPath(src){return String(src||'').split('?')[0];}
function mergeImportedModelPhotos(product,id=product.id){
  const hiddenPaths=new Set((product.hiddenImportedModelPhotos||[]).map(photoPath));
  const importedSources=(modelImagesByProductId[id]||[]).map(src=>`${src}?v=20261103-modelos-seleccionados-01`);
  if(!importedSources.length)return product;
  const modelSources=importedSources.filter(src=>!hiddenPaths.has(photoPath(src)));
  const modelPaths=new Set(modelSources.map(photoPath));
  for(const target of [product,...(product.purchaseOptions||[])]){
    const g=target.gallery||={sources:[],colorGalleryIndexByNormalizedColor:{}},previousSources=[...(g.sources||[])].filter(src=>!hiddenPaths.has(photoPath(src))),assignedSources={};
    for(const color of target.colors||product.colors||[]){
      const key=model.normalize(color),directIndex=g.colorGalleryIndexByNormalizedColor?.[key];
      if(directIndex!=null&&previousSources[directIndex]){assignedSources[key]=previousSources[directIndex];continue;}
      const legacy=Object.entries(g.colorMap||{}).find(([name])=>model.normalize(name)===key);
      if(legacy){const legacyIndex=(g.photoNumbers||[]).indexOf(Number(legacy[1]));if(legacyIndex>=0&&previousSources[legacyIndex])assignedSources[key]=previousSources[legacyIndex];}
    }
    const previousPaths=new Set(previousSources.map(photoPath));
    g.sources=product.galleryOrderManaged
      ? [...previousSources,...modelSources.filter(src=>!previousPaths.has(photoPath(src)))]
      : [...modelSources,...previousSources.filter(src=>!modelPaths.has(photoPath(src)))];
    g.colorGalleryIndexByNormalizedColor=Object.fromEntries(Object.entries(assignedSources).map(([color,src])=>[color,g.sources.findIndex(candidate=>photoPath(candidate)===photoPath(src))]).filter(([,index])=>index>=0));
  }
  return product;
}
function catalogRowWithImportedModelPhotos(row){return{...row,payload:mergeImportedModelPhotos(clone(row.payload),Number(row.id))};}
function loadCardImage(img){
  const src=img.dataset.src;if(!src)return;delete img.dataset.src;
  img.onerror=()=>{if(img.dataset.retried)return;img.dataset.retried='true';const separator=src.includes('?')?'&':'?';setTimeout(()=>{img.src=`${src}${separator}retry=${Date.now()}`;},250);};
  img.onload=()=>{img.onerror=null;delete img.dataset.retried;};img.src=src;
}
function queueCardImage(img,src){img.decoding='async';img.dataset.src=src;if(cardImageObserver)cardImageObserver.observe(img);else loadCardImage(img);}
function colorPhoto(p,color){const g=galleryFor(p);const n=model.normalize(color);const idx=g.colorGalleryIndexByNormalizedColor?.[n];if(idx!=null)return g.sources[idx];const match=Object.entries(g.colorMap||{}).find(([c])=>model.normalize(c)===n);if(match){const i=(g.photoNumbers||[]).indexOf(Number(match[1]));if(i>=0)return g.sources[i];}return '';}
function removeColorPhoto(p,color){
  const g=p.gallery;if(!g)return;
  for(const key of Object.keys(g.colorGalleryIndexByNormalizedColor||{}))if(model.normalize(key)===model.normalize(color))delete g.colorGalleryIndexByNormalizedColor[key];
  for(const key of Object.keys(g.colorMap||{}))if(model.normalize(key)===model.normalize(color))delete g.colorMap[key];
}
function normalizeGallery(p){
  const g=p.gallery||={sources:[],colorGalleryIndexByNormalizedColor:{}},mapped={...(g.colorGalleryIndexByNormalizedColor||{})};
  for(const color of p.colors||[]){const key=model.normalize(color);if(mapped[key]!=null)continue;const src=colorPhoto(p,color),index=g.sources.indexOf(src);if(index>=0)mapped[key]=index;}
  g.colorGalleryIndexByNormalizedColor=mapped;delete g.colorMap;delete g.photoNumbers;return g;
}
function photoSrc(src){const pending=pendingPhotos.get(src);return pending?.url||(src?asset(src):'');}
function remapGallery(g,previous){g.colorGalleryIndexByNormalizedColor=Object.fromEntries(Object.entries(previous).map(([color,src])=>[color,g.sources.indexOf(src)]).filter(([,index])=>index>=0));}
function galleryAssignments(g){return Object.fromEntries(Object.entries(g.colorGalleryIndexByNormalizedColor||{}).map(([color,index])=>[color,g.sources[index]]).filter(([,src])=>src));}
function resetPhotos(){for(const v of pendingPhotos.values())URL.revokeObjectURL(v.url);pendingPhotos.clear();}
function refreshCollectionControls(){
  const values=[...collections.values()].sort((a,b)=>(a.position??999)-(b.position??999)).map(r=>[r.id,r.payload.name]);
  selectOptions($('collection-filter'),[['','Todas las colecciones'],...values]);renderCollections();
}
function renderProductCollections(selected=[]){
  const chosen=new Set(selected.filter(Boolean)),list=$('product-collections');list.replaceChildren();
  for(const row of [...collections.values()].sort((a,b)=>(a.position??999)-(b.position??999))){
    const label=el('label',null,'product-collection-option'),checkbox=el('input'),text=el('span');
    checkbox.type='checkbox';checkbox.name='product-collection';checkbox.value=row.id;checkbox.checked=chosen.has(row.id);
    text.append(el('strong',row.payload.name),el('small',row.payload.type==='preorder'?'Preventa':'Stock'));
    label.append(checkbox,text);list.append(label);
  }
}
async function loadCollections(){
  collections=new Map(seed.collections.map((payload,position)=>[payload.id,{id:payload.id,payload:{...payload,type:payload.type||(legacyPreorders.has(payload.id)?'preorder':'stock')},position,version:0}]));
  if(api.configured&&!preview){
    try{for(const row of await api.listCollections())collections.set(row.id,row);}
    catch(error){notice('Los productos están disponibles, pero falta activar la administración de colecciones. Ejecutá la actualización SQL.');}
  }
  refreshCollectionControls();
}
function renderCollections(){
  const list=$('collections-list');list.replaceChildren();
  const ordered=[...collections.values()].sort((a,b)=>(a.position??999)-(b.position??999));
  ordered.forEach((row,index)=>{const c=row.payload,card=el('article',null,'collection-card'),kind=el('span',c.hidden?'Oculta':c.type==='preorder'?'Preventa':'Stock','collection-kind'+(c.type==='preorder'?' preorder':''));card.append(kind,el('h3',c.name),el('p',c.label||c.tagline||'Sin descripción'));const edit=el('button','Editar colección');edit.type='button';edit.onclick=()=>openCollectionEditor(row.id);const up=el('button','↑');up.disabled=index===0;up.onclick=()=>moveCollection(index,-1);const down=el('button','↓');down.disabled=index===ordered.length-1;down.onclick=()=>moveCollection(index,1);const hide=el('button',c.hidden?'Mostrar':'Ocultar');hide.onclick=()=>updateCollection(row,{hidden:!c.hidden});card.append(edit,up,down,hide);list.append(card);});
}
async function updateCollection(row,changes){
  if(collectionBusy||preview)return;collectionBusy=true;
  try{const payload={...clone(row.payload),...changes,position:changes.position??row.position};const result=await api.saveCollection(row.id,row.version,payload);collections.set(result.id,result);refreshCollectionControls();notice('Colección actualizada.');}
  catch(error){notice(error.message);}finally{collectionBusy=false;}
}
async function moveCollection(index,direction){
  // Renumera todas las colecciones 0, 1, 2… (antes intercambiaba dos números y, si eran iguales, no cambiaba nada).
  if(collectionBusy||preview)return;const ordered=[...collections.values()].sort((a,b)=>(a.position??999)-(b.position??999)),target=index+direction;if(target<0||target>=ordered.length)return;
  const [moved]=ordered.splice(index,1);ordered.splice(target,0,moved);const changes=ordered.map((row,position)=>[row,position]).filter(([row,position])=>row.position!==position);
  collectionBusy=true;notice('Reordenando colecciones…');
  try{for(const [row,position] of changes){const saved=await api.saveCollection(row.id,row.version,{...clone(row.payload),position});collections.set(saved.id,saved);}refreshCollectionControls();notice('Listo: el catálogo ya muestra las colecciones en este orden (puede tardar unos segundos en actualizarse).');}
  catch(error){notice(error.message);}finally{collectionBusy=false;}
}
function openCollectionEditor(id=null){
  editingCollectionId=id;const row=id?collections.get(id):null;collectionVersion=row?.version||0;const c=row?.payload||{name:'',label:'',tagline:'',type:'stock'};
  $('collection-editor-title').textContent=id?'Editar colección':'Agregar colección';$('collection-name').value=c.name||'';$('collection-label').value=c.label||'';$('collection-tagline').value=c.tagline||'';$('collection-estimated-date').value=c.estimatedDate||'';$('collection-countdown').value=String(c.showCountdown!==false);$('collection-countdown-label').value=c.countdownLabel||'';
  const radio=document.querySelector(`input[name="collection-type"][value="${c.type||'stock'}"]`);if(radio)radio.checked=true;$('collection-save-status').textContent='';$('save-collection').disabled=preview;$('save-collection').textContent=preview?'Vista previa · sin publicar':'Guardar colección';$('collection-editor').showModal();
}
function closeCollectionEditor(){if(collectionBusy)return;$('collection-editor').close();editingCollectionId=null;}
async function saveCollection(event){
  event.preventDefault();if(preview||collectionBusy)return;
  const existing=editingCollectionId?clone(collections.get(editingCollectionId)?.payload||{}):{},payload={...existing,name:$('collection-name').value.trim(),label:$('collection-label').value.trim(),tagline:$('collection-tagline').value.trim(),type:document.querySelector('input[name="collection-type"]:checked')?.value,estimatedDate:$('collection-estimated-date').value,showCountdown:$('collection-countdown').value==='true',countdownLabel:$('collection-countdown-label').value.trim()};
  try{model.validateCollection(payload);}catch(error){$('collection-save-status').textContent=error.message;return;}
  const id=editingCollectionId||model.collectionId(payload.name);if(!editingCollectionId&&collections.has(id)){$('collection-save-status').textContent='Ya existe una colección con ese nombre.';return;}
  payload.id=id;payload.position=editingCollectionId?(collections.get(id).position??collections.size):collections.size;collectionBusy=true;$('save-collection').disabled=true;$('collection-save-status').textContent='Guardando colección…';
  try{const result=await api.saveCollection(id,collectionVersion,payload);collections.set(result.id,result);refreshCollectionControls();$('collection-editor').close();editingCollectionId=null;notice('Colección publicada. El catálogo se actualizará en unos segundos.');}
  catch(error){$('collection-save-status').textContent=error.message;}finally{collectionBusy=false;$('save-collection').disabled=preview;}
}
async function loadRecords(){
  const next=new Map(seed.products.map(p=>[p.id,{id:p.id,payload:mergeImportedModelPhotos(p,p.id),version:0}]));
  if(api.configured&&!preview){for(const r of await api.list())next.set(Number(r.id),catalogRowWithImportedModelPhotos(r));}
  records=next;renderCards();
}
function renderCards(){
  cardImageObserver?.disconnect();
  const q=model.normalize($('search').value),collection=$('collection-filter').value;
  const list=[...records.values()].filter(r=>Boolean(r.payload.archived)===showArchived&&(!collection||(r.payload.collections||[r.payload.collection]).includes(collection))&&model.normalize(r.payload.name+' '+(r.payload.orderNumber||'')).includes(q));
  $('count').textContent=`${list.length} productos`;
  $('products').replaceChildren();
  for(const r of list){const p=r.payload,card=el('article',null,'card'),img=el('img');img.alt=p.name;
    const src=galleryFor(p).sources[0];if(src)queueCardImage(img,asset(src));else img.alt='Sin foto · '+p.name;
    const body=el('div',null,'card-info');body.append(el('span',p.isHidden?'Oculto':p.inStock===false?'Sin stock':p.subcategory,'badge'),el('h3',p.name),el('p',p.orderNumber||'Sin código'),el('p',`${p.colors.length} colores · ${p.packaging||p.purchaseOptions?.length?'Curva cargada':'Curva pendiente'}`));
    const actions=el('div',null,'actions');for(const [label,curve] of [['Editar',false],['Editar curva',true]]){const b=el('button',label);b.onclick=()=>openEditor(r.id,curve);actions.append(b);}if(!preview&&r.version>0){const history=el('button','Historial');history.onclick=()=>openHistory(Number(r.id));actions.append(history);const archive=el('button',p.archived?'Restaurar':'Archivar');archive.onclick=()=>setArchived(Number(r.id),!p.archived);actions.append(archive);}body.append(actions);card.append(img,body);$('products').append(card);
  }
}
async function setArchived(id,archived){
  if(archiveBusy||preview)return;const row=records.get(id);if(!row)return;
  if(archived&&!confirm(`¿Archivar ${row.payload.name}? Dejará de verse en el catálogo, pero se puede restaurar.`))return;
  archiveBusy=true;notice(archived?'Archivando producto…':'Restaurando producto…');
  try{const payload=clone(row.payload);payload.archived=archived;const result=await api.save(id,row.version,payload);const [persisted]=await api.getProducts([id]);if(!persisted||persisted.version!==result.version)throw new Error('No se pudo verificar el cambio.');records.set(id,catalogRowWithImportedModelPhotos(persisted));renderCards();notice(archived?'Producto archivado. Podés recuperarlo desde “Ver archivados”.':'Producto restaurado y nuevamente visible.');}
  catch(error){notice(error.message);}finally{archiveBusy=false;}
}
async function openHistory(id){
  const current=records.get(id),list=$('history-list');
  $('history-title').textContent=`Historial · ${current.payload.name}`;
  list.replaceChildren(el('p','Cargando versiones…'));
  $('history-dialog').showModal();
  try{
    const revisions=await api.history(id);list.replaceChildren();
    for(const revision of revisions){
      const row=el('article',null,'history-row'),info=el('div'),date=new Date(revision.changed_at),photos=revision.payload.gallery?.sources?.length||0;
      info.append(el('strong',`Versión ${revision.version}`),el('small',`${date.toLocaleString('es-AR')} · ${revision.payload.colors?.length||0} colores · ${photos} fotos`));
      if(revision.version===current.version)info.append(el('span','Versión actual','history-current'));
      else{const restore=el('button','Restaurar esta versión');restore.type='button';restore.onclick=()=>restoreHistory(id,revision.version);row.append(info,restore);list.append(row);continue;}
      row.append(info);list.append(row);
    }
    if(!revisions.length)list.append(el('p','Todavía no hay versiones guardadas.'));
  }catch(error){list.replaceChildren(el('p',error.message||'No se pudo cargar el historial.'));}
}
async function restoreHistory(id,targetVersion){
  if(historyBusy||!confirm(`¿Restaurar la versión ${targetVersion}? La versión actual seguirá disponible en el historial.`))return;
  const current=records.get(id);historyBusy=true;
  try{
    const result=await api.restore(id,targetVersion,current.version),[persisted]=await api.getProducts([id]);
    if(!persisted||persisted.version!==result.version)throw new Error('La restauración se recibió, pero no se pudo verificar. Recargá antes de volver a intentar.');
    records.set(id,catalogRowWithImportedModelPhotos(persisted));$('history-dialog').close();renderCards();notice(`Versión ${targetVersion} restaurada y verificada. El catálogo se actualizará en unos segundos.`);
  }catch(error){notice(error.message||'No se pudo restaurar la versión.');}
  finally{historyBusy=false;}
}
async function openEditor(id,curve=false){
  if(id!=null&&api.configured&&!preview){
    try{const [latest]=await api.getProducts([Number(id)]);if(latest)records.set(Number(id),catalogRowWithImportedModelPhotos(latest));}
    catch(e){notice('No se pudo cargar la última versión. '+e.message);return;}
  }
  resetPhotos();savedPackaging.clear();currentGroup=0;galleryDirty=false;editingId=id;version=id==null?0:records.get(id).version;
  editing=id==null?{name:'',orderNumber:'',category:'MUJER',subcategory:'Camperas',collection:'produccion-invierno-2027',collections:['produccion-invierno-2027'],colors:[],outOfStockColors:[],sizes:[],packaging:{rows:[]},packingType:'mixed-colors',sourcePacking:'CAJA SURTIDA DE COLORES',inStock:true,description:'',gallery:{sources:[],colorGalleryIndexByNormalizedColor:{}},preserveProductName:true,preserveCatalogColors:true}:clone(records.get(id).payload);
  editing.outOfStockColors=Array.isArray(editing.outOfStockColors)?editing.outOfStockColors:[];editing.outOfStockVariants=editing.outOfStockVariants&&typeof editing.outOfStockVariants==='object'?editing.outOfStockVariants:{};
  editing.packingType||=inferredPackingType(editing.sourcePacking);if(editing.purchaseOptions?.length)editing.purchaseOptions.forEach(normalizeOption);
  normalizeGallery(editing);
  dirty=false;$('save-status').textContent='';$('editor-title').textContent=id==null?'Agregar producto':editing.name;$('save').textContent=preview?'Vista previa · sin publicar':id==null?'Publicar producto':'Guardar cambios';$('save').disabled=preview;
  for(const [input,key] of [['name','name'],['code','orderNumber'],['gender','category'],['description','description']])$(input).value=editing[key]||'';$('subcategory').value=(Array.isArray(editing.subcategories)&&editing.subcategories.length?editing.subcategories:[editing.subcategory]).filter(Boolean).join(', ');
  renderProductCollections(Array.isArray(editing.collections)&&editing.collections.length?editing.collections:[editing.collection]);
  $('stock').checked=editing.inStock!==false;$('hidden-product').checked=editing.isHidden===true;$('preserve-name').checked=editing.preserveProductName===true;
  $('product-badge').value=editing.customBadge?.label||'';$('product-badge-color').value=/^#[0-9a-f]{6}$/i.test(editing.customBadge?.color||'')?editing.customBadge.color:'#9d4f38';
  $('product-price').value=editing.price!=null&&Number.isFinite(Number(editing.price))?editing.price:'';
  $('product-video').value=editing.videoUrl||'';
  renderRelatedProductOptions(editing.relatedProductIds||[]);
  $('new-color').disabled=false;$('add-color').disabled=false;refreshOptionEditor();
  renderColors();renderPhotos();renderCurve();$('editor').showModal();if(curve)$('curve-section').scrollIntoView({block:'start'});
}
function closeEditor(){if(busy||uploads)return;if(dirty&&!confirm('¿Cerrar sin guardar los cambios?'))return;$('editor').close();resetPhotos();editing=null;dirty=false;}
function renderColors(){
  $('colors').replaceChildren();
  for(const color of editing.colors){const row=el('div',null,'color-row'),src=colorPhoto(editing,color),img=el('img');img.alt=src?'Foto vinculada a '+color:'Sin foto vinculada';if(src)img.src=photoSrc(src);
    const title=el('strong',color,'color-name'),status=el('span',src?'Foto vinculada':'Sin foto vinculada','color-photo-status'),stock=el('label',null,'color-stock-toggle'+(colorIsInStock(color)?'':' out')),checkbox=el('input');checkbox.type='checkbox';checkbox.checked=colorIsInStock(color);checkbox.setAttribute('aria-label',`${color} en stock`);checkbox.onchange=()=>setColorStock(color,checkbox.checked);stock.append(checkbox,document.createTextNode(checkbox.checked?'En stock':'Fuera de stock'));row.append(img,title,status,stock);
    const remove=el('button','Quitar');remove.type='button';remove.onclick=()=>{if(!confirm('¿Quitar el color '+color+' y sus curvas?'))return;removeColorPhoto(editing,color);editing.colors=editing.colors.filter(c=>c!==color);editing.outOfStockColors=editing.outOfStockColors.filter(c=>model.normalize(c)!==model.normalize(color));for(const key of Object.keys(editing.outOfStockVariants||{}))if(model.normalize(key)===model.normalize(color))delete editing.outOfStockVariants[key];if(editing.packaging)editing.packaging.rows=editing.packaging.rows.filter(r=>r.color!==color);syncColorAcrossOptions(color,true);galleryDirty=true;dirty=true;renderColors();renderPhotos();renderOptionColors();renderCurve();};row.append(remove);
    $('colors').append(row);
  }
}
function bytes(value){return value<1024*1024?`${Math.max(1,Math.round(value/1024))} KB`:`${(value/1024/1024).toFixed(1)} MB`;}
async function addPhotos(files){
  uploads++;$('add-photos').disabled=true;$('save').disabled=true;$('save-status').textContent='Optimizando fotos…';let before=0,after=0,added=0,lastError='';
  try{
    for(const file of files){try{const result=await imageOptimizer.optimize(file);if(result.blob.size>5*1024*1024)throw new Error('La foto sigue pesando más de 5 MB después de optimizarla.');const key='pending:'+crypto.randomUUID();pendingPhotos.set(key,{blob:result.blob,url:URL.createObjectURL(result.blob),name:file.name,originalBytes:result.originalBytes});normalizeGallery(editing).sources.push(key);before+=result.originalBytes;after+=result.optimizedBytes;added++;galleryDirty=true;dirty=true;}catch(error){lastError=error.message||String(error);}}
    renderPhotos();renderColors();if(added)$('save-status').textContent=`${added} foto${added===1?'':'s'} optimizada${added===1?'':'s'} y lista${added===1?'':'s'} para publicar (${bytes(before)} → ${bytes(after)}).`;else if(lastError)message(new Error(lastError));
  }finally{uploads--;$('add-photos').value='';$('add-photos').disabled=false;$('save').disabled=preview||busy||uploads>0;}
}

function adminPhotoUrls(payload){return [...new Set([...(payload.gallery?.sources||[]),...(payload.purchaseOptions||[]).flatMap(option=>option.gallery?.sources||[])].filter(src=>String(src).includes('/storage/v1/object/public/catalog-photos/')))];}
function replacePhotoUrl(payload,from,to){window.PhotoFrames?.remap(payload,from,to);for(const target of [payload,...(payload.purchaseOptions||[])])if(target.gallery)target.gallery.sources=target.gallery.sources.map(src=>src===from?to:src);}
async function optimizeExistingPhotos(){
  if(preview||photoMaintenanceBusy)return;const affected=[...records.values()].filter(row=>adminPhotoUrls(row.payload).length);const total=[...new Set(affected.flatMap(row=>adminPhotoUrls(row.payload)))].length;
  if(!total){notice('No hay fotos de Administración para optimizar.');return;}
  if(!confirm(`Se revisarán ${total} fotos de ${affected.length} productos. Sólo se reemplazarán las que queden más livianas. ¿Continuar?`))return;
  photoMaintenanceBusy=true;$('optimize-photos').disabled=true;$('add-product').disabled=true;const replacements=new Map();let reviewed=0,optimized=0,before=0,after=0;
  try{
    for(const url of [...new Set(affected.flatMap(row=>adminPhotoUrls(row.payload)))]){notice(`Optimizando fotos… ${reviewed+1} de ${total}`);const response=await fetch(url);if(!response.ok)throw new Error('No se pudo descargar una foto existente.');const original=await response.blob(),result=await imageOptimizer.optimize(original);before+=original.size;
      if(result.changed&&result.blob.type==='image/webp'&&result.blob.size<original.size*.95){const next=await api.upload(result.blob);replacements.set(url,next);after+=result.blob.size;optimized++;}else after+=original.size;reviewed++;
    }
    let saved=0;for(const row of affected){const payload=clone(row.payload);let changed=false;for(const from of adminPhotoUrls(payload)){const to=replacements.get(from);if(to){replacePhotoUrl(payload,from,to);changed=true;}}if(!changed)continue;notice(`Actualizando productos… ${saved+1}`);const result=await api.save(Number(row.id),row.version,payload);records.set(Number(result.id),catalogRowWithImportedModelPhotos(result));saved++;}
    renderCards();notice(`Listo: ${optimized} fotos optimizadas en ${saved} productos (${bytes(before)} → ${bytes(after)}).`);
  }catch(error){notice(`La optimización se detuvo después de revisar ${reviewed} fotos. ${error.message||error}`);}
  finally{photoMaintenanceBusy=false;$('optimize-photos').disabled=false;$('add-product').disabled=false;}
}
function renderPhotos(){
  const list=$('photos'),g=normalizeGallery(editing);list.replaceChildren();
  if(!g.sources.length){list.append(el('p','Todavía no hay fotos. Podés publicar el producto y agregarlas después.','empty-photos'));return;}
  g.sources.forEach((src,index)=>{const card=el('article',null,'photo-item'),img=el('img');img.src=photoSrc(src);img.alt=`Foto ${index+1} de ${editing.name||'producto'}`;const info=el('div',null,'photo-info');info.append(el('strong',`Foto ${index+1}`));const select=el('select');select.setAttribute('aria-label',`Color de la foto ${index+1}`);select.append(new Option('Sin vincular a un color',''));
    for(const color of editing.colors)select.append(new Option(color,model.normalize(color)));const assigned=Object.entries(g.colorGalleryIndexByNormalizedColor||{}).find(([,photoIndex])=>photoIndex===index);select.value=assigned?.[0]||'';select.onchange=()=>{for(const key of Object.keys(g.colorGalleryIndexByNormalizedColor||{}))if(g.colorGalleryIndexByNormalizedColor[key]===index||key===select.value)delete g.colorGalleryIndexByNormalizedColor[key];if(select.value)g.colorGalleryIndexByNormalizedColor[select.value]=index;galleryDirty=true;dirty=true;renderColors();renderPhotos();};info.append(el('label','Vincular con un color (opcional)'));info.lastChild.append(select);
    const controls=el('div',null,'photo-actions'),up=el('button','←'),down=el('button','→'),remove=el('button','Quitar');up.type=down.type=remove.type='button';up.title='Mover antes';down.title='Mover después';up.disabled=index===0;down.disabled=index===g.sources.length-1;up.onclick=()=>movePhoto(index,index-1);down.onclick=()=>movePhoto(index,index+1);remove.onclick=()=>removePhoto(index);controls.append(up,down,remove);card.append(img,info,controls);list.append(card);});
}
function movePhoto(from,to){const g=normalizeGallery(editing),mapped=galleryAssignments(g),[src]=g.sources.splice(from,1);g.sources.splice(to,0,src);remapGallery(g,mapped);galleryDirty=true;dirty=true;renderPhotos();renderColors();}
function removePhoto(index){const g=normalizeGallery(editing),mapped=galleryAssignments(g),[src]=g.sources.splice(index,1),pending=pendingPhotos.get(src),importedPaths=new Set((modelImagesByProductId[editingId]||[]).map(photoPath));if(importedPaths.has(photoPath(src)))editing.hiddenImportedModelPhotos=[...new Set([...(editing.hiddenImportedModelPhotos||[]).map(photoPath),photoPath(src)])];if(pending){URL.revokeObjectURL(pending.url);pendingPhotos.delete(src);}remapGallery(g,mapped);galleryDirty=true;dirty=true;renderPhotos();renderColors();}
function syncOptionGalleries(p){
  if(!galleryDirty||!p.purchaseOptions?.length)return;const g=normalizeGallery(p),linkedBySource=new Map();for(const [color,index] of Object.entries(g.colorGalleryIndexByNormalizedColor||{})){const src=g.sources[index];if(src){const colors=linkedBySource.get(src)||[];colors.push(color);linkedBySource.set(src,colors);}}
  for(const option of p.purchaseOptions){const allowed=new Set((option.colors||[]).map(model.normalize)),sources=g.sources.filter(src=>!linkedBySource.has(src)||linkedBySource.get(src).some(color=>allowed.has(color)));option.gallery={sources,colorGalleryIndexByNormalizedColor:Object.fromEntries(Object.entries(g.colorGalleryIndexByNormalizedColor||{}).map(([color,index])=>[color,sources.indexOf(g.sources[index])]).filter(([color,index])=>allowed.has(color)&&index>=0))};}
}
function renderCurve(){
  const g=group();$('pending').checked=!g.packaging;$('curve-controls').hidden=!g.packaging;$('sizes').value=(g.sizes||[]).join(', ');
  $('curve-table').replaceChildren();if(!g.packaging)return;
  const note=el('p',g.packingType==='single-color'?'Cada fila representa una caja completa del color elegido.':'La caja combina las cantidades de todos los colores de esta opción.','curve-packaging-note');$('curve-table').append(note);
  const table=el('table'),head=el('tr');head.append(el('th','Color'),el('th','Stock'));for(const size of g.sizes||[])head.append(el('th',size));head.append(el('th',g.packingType==='single-color'?'Piezas por caja':'Subtotal'));const thead=el('thead');thead.append(head);table.append(thead);const tbody=el('tbody');
  for(const row of g.packaging.rows){const inStock=colorIsInStock(row.color),tr=el('tr');tr.className=inStock?'curve-row-in-stock':'curve-row-out-of-stock';const name=el('th',row.color);name.scope='row';if(row.curveText)name.append(el('small',' · '+row.curveText));const stock=el('td'),stockBadge=el('span',inStock?'Disponible':'Agotado','curve-stock-badge '+(inStock?'in-stock':'out-of-stock'));stock.append(stockBadge);tr.append(name,stock);const total=el('td');
    const updateTotal=()=>{const values=(g.sizes||[]).map(s=>row.sizePieces?.[s]);total.textContent=values.length&&values.every(Number.isInteger)?values.reduce((a,b)=>a+b,0):'—';};
    for(const size of g.sizes||[]){const td=el('td'),input=el('input');input.type='number';input.min='0';input.max='9999';input.step='1';input.value=row.sizePieces?.[size]??'';input.setAttribute('aria-label',`${row.color}, talle ${size}`);
      input.oninput=()=>{row.sizePieces||={};row.sizePieces[size]=input.value===''?null:Number(input.value);delete row.curveText;delete row.pieces;dirty=true;updateTotal();};const availability=el('label',null,'curve-size-stock'),checkbox=el('input');checkbox.type='checkbox';checkbox.checked=sizeIsInStock(row.color,size);checkbox.setAttribute('aria-label',`${row.color}, talle ${size} disponible`);checkbox.onchange=()=>{setSizeStock(row.color,size,checkbox.checked);availability.classList.toggle('out',!checkbox.checked);availability.lastChild.textContent=checkbox.checked?'Disponible':'Agotado';};availability.classList.toggle('out',!checkbox.checked);availability.append(checkbox,document.createTextNode(checkbox.checked?'Disponible':'Agotado'));td.append(input,availability);tr.append(td);}
    updateTotal();tr.append(total);tbody.append(tr);
  }table.append(tbody);$('curve-table').append(table);
}
function preparePayload(){
  if(group().packaging && $('sizes').value.trim() !== (group().sizes||[]).join(', ')) throw new Error('Tocá «Aplicar talles» para confirmar la nueva lista antes de guardar.');
  const p=clone(editing);for(const [input,key] of [['name','name'],['code','orderNumber'],['gender','category'],['description','description']])p[key]=$(input).value.trim();const categories=parseProductCategories($('subcategory').value);p.subcategory=categories[0];if(categories.length>1)p.subcategories=categories;else delete p.subcategories;
  const selectedCollections=[...document.querySelectorAll('input[name="product-collection"]:checked')].map(input=>input.value);
  const primaryCollection=selectedCollections.includes(editing.collection)?editing.collection:selectedCollections[0];
  p.collection=primaryCollection||'';p.collections=primaryCollection?[primaryCollection,...selectedCollections.filter(id=>id!==primaryCollection)]:[];
  p.inStock=$('stock').checked;p.isHidden=$('hidden-product').checked;p.preserveProductName=$('preserve-name').checked;
  const badgeLabel=$('product-badge').value.trim();if(badgeLabel)p.customBadge={label:badgeLabel,color:$('product-badge-color').value};else delete p.customBadge;
  const price=$('product-price').value.trim();if(price!=='')p.price=Number(price);else delete p.price;
  const videoUrl=$('product-video').value.trim();if(videoUrl)p.videoUrl=videoUrl;else delete p.videoUrl;
  const relatedIds=[...$('related-products').selectedOptions].map(option=>Number(option.value));if(relatedIds.length)p.relatedProductIds=relatedIds;else delete p.relatedProductIds;
  const groups=p.purchaseOptions?.length?p.purchaseOptions:[p];
  p.outOfStockColors=(p.outOfStockColors||[]).filter(color=>p.colors.some(item=>model.normalize(item)===model.normalize(color)));
  p.outOfStockVariants=Object.fromEntries(
    Object.entries(p.outOfStockVariants||{})
      .filter(([color,sizes])=>p.colors.some(item=>model.normalize(item)===model.normalize(color))&&Array.isArray(sizes))
      .map(([color,sizes])=>[color,[...new Set(sizes.filter(size=>groups.some(item=>(item.sizes||[]).some(value=>model.normalize(value)===model.normalize(size)))))]])
      .filter(([,sizes])=>sizes.length)
  );
  if(p.purchaseOptions?.length){p.sizes=[...new Set(p.purchaseOptions.flatMap(o=>o.sizes||[]))];p.packaging=clone(p.purchaseOptions[0].packaging);p.sourcePacking='';p.purchaseOptions.forEach(option=>{option.outOfStockColors=clone(p.outOfStockColors);option.sourcePacking=model.packingLabel(option.packingType);});}
  else p.sourcePacking=model.packingLabel(p.packingType);
  model.validate(p, editingId == null ? null : records.get(editingId).payload);
  for(const g of groups)model.recalculate(g.packaging,g.packingType);
  syncOptionGalleries(p);
  p.galleryOrderManaged=true;
  return p;
}
async function save(event){event.preventDefault();if(preview||busy||uploads)return;let payload;
  try{payload=preparePayload();}catch(e){message(e);return;}
  busy=true;$('save').disabled=true;$('save-status').textContent='Guardando fotos y producto…';
  try{
    for(const [key,photo] of pendingPhotos){photo.remoteUrl||=await api.upload(photo.blob);for(const target of [payload,...(payload.purchaseOptions||[])]){const g=target.gallery;if(!g)continue;g.sources=g.sources.map(src=>src===key?photo.remoteUrl:src);}window.PhotoFrames?.remap(payload,key,photo.remoteUrl);}
    window.PhotoFrames?.prune(payload);
    if(editingId==null&&!payload.createdAt)payload.createdAt=new Date().toISOString();
    const result=await api.save(editingId,version,payload);
    const [persisted]=await api.getProducts([Number(result.id)]);
    if(!persisted||persisted.version!==result.version||JSON.stringify(persisted.payload)!==JSON.stringify(result.payload))throw new Error('El servidor recibió el cambio, pero no pudimos verificarlo. No cierres esta ventana y volvé a intentar en unos segundos.');
    records.set(Number(persisted.id),catalogRowWithImportedModelPhotos(persisted));version=persisted.version;dirty=false;$('editor').close();resetPhotos();editing=null;renderCards();notice('Publicado y verificado en la nube. El catálogo se actualizará en unos segundos.');
  }catch(e){message(e);}finally{busy=false;$('save').disabled=preview;}
}
ensurePriceFields();
ensureVideoField();
ensureRelatedProductsField();
$('add-product').onclick=()=>openEditor(null);$('close-editor').onclick=closeEditor;$('cancel').onclick=closeEditor;
{const settingsButton=el('button','Diseño, flyers y orden');settingsButton.type='button';settingsButton.onclick=()=>{location.href='settings.html';};$('optimize-photos').before(settingsButton);}
$('close-history').onclick=()=>{if(!historyBusy)$('history-dialog').close();};$('history-dialog').addEventListener('cancel',event=>{if(historyBusy)event.preventDefault();});
$('editor').addEventListener('cancel',e=>{e.preventDefault();closeEditor();});$('product-form').addEventListener('submit',save);
$('product-form').addEventListener('input',()=>{dirty=true;});window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue='';}});
$('add-photos').onchange=()=>addPhotos([...$('add-photos').files]);
$('add-color').onclick=()=>{const color=$('new-color').value.trim();if(!color)return;if(editing.colors.some(c=>model.normalize(c)===model.normalize(color))){message('Ese color ya existe.');return;}editing.colors.push(color);if(editing.packaging)editing.packaging.rows.push({color,sizePieces:Object.fromEntries(editing.sizes.map(s=>[s,null]))});syncColorAcrossOptions(color);$('new-color').value='';dirty=true;renderColors();renderPhotos();renderOptionColors();renderCurve();};
$('new-color').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('add-color').click();}};
$('purchase-mode').onchange=()=>{$('purchase-mode').value==='multiple'?enableMultipleOptions():disableMultipleOptions();};
$('option').onchange=()=>{currentGroup=Number($('option').value);refreshOptionEditor();renderCurve();};
$('option-name').oninput=()=>{const value=$('option-name').value.trim();if(value){group().label=value;$('option').options[currentGroup].textContent=value;dirty=true;}};
$('option-price').oninput=()=>{const value=$('option-price').value.trim();if(value==='')delete group().price;else group().price=Number(value);dirty=true;};
$('option-image-product').onchange=()=>{const value=Number($('option-image-product').value);if(value)group().imageProductId=value;else delete group().imageProductId;dirty=true;};
$('packing-type').onchange=()=>{const g=group();g.packingType=$('packing-type').value;g.sourcePacking=model.packingLabel(g.packingType);dirty=true;renderCurve();};
$('add-option').onclick=()=>{const source=group(),type=source.packingType==='single-color'?'mixed-colors':'single-color',next=makeOption(source,type,optionLabel(type));editing.purchaseOptions.push(next);currentGroup=editing.purchaseOptions.length-1;dirty=true;refreshOptionEditor();renderCurve();};
$('duplicate-option').onclick=()=>{const source=group(),next=makeOption(source,source.packingType,`${source.label} copia`);editing.purchaseOptions.push(next);currentGroup=editing.purchaseOptions.length-1;dirty=true;refreshOptionEditor();renderCurve();};
$('remove-option').onclick=()=>{if(editing.purchaseOptions.length<=2){message('Para usar varias opciones de compra necesitás al menos dos.');return;}editing.purchaseOptions.splice(currentGroup,1);currentGroup=Math.max(0,currentGroup-1);dirty=true;refreshOptionEditor();renderCurve();};
$('pending').onchange=()=>{const g=group();if($('pending').checked){savedPackaging.set(currentGroup,clone({packaging:g.packaging,sizes:g.sizes}));delete g.packaging;g.sizes=[];}else{const saved=savedPackaging.get(currentGroup);if(saved){g.packaging=saved.packaging;g.sizes=saved.sizes;}else{g.sizes=[];g.packaging={rows:(g.colors||editing.colors).map(color=>({color,sizePieces:{}}))};}}dirty=true;renderCurve();};
$('set-sizes').onclick=()=>{try{const g=group(),next=model.sizes($('sizes').value);if(g.sizes.some(s=>!next.includes(s))&&!confirm('Los talles quitados perderán sus cantidades. ¿Continuar?'))return;g.sizes=next;for(const row of g.packaging.rows){row.sizePieces=Object.fromEntries(next.map(s=>[s,row.sizePieces?.[s]??null]));delete row.curveText;delete row.pieces;}dirty=true;renderCurve();}catch(e){message(e);}};
$('copy-curve').onclick=()=>{try{const g=group(),first=g.packaging.rows[0];if(!first||!g.sizes.length)throw new Error('Primero agregá colores, talles y completá la primera curva.');g.sizes.forEach(s=>model.quantity(first.sizePieces[s]));for(const row of g.packaging.rows){row.sizePieces=clone(first.sizePieces);delete row.curveText;delete row.pieces;}dirty=true;renderCurve();}catch(e){message(e);}};
$('search').oninput=renderCards;$('collection-filter').onchange=renderCards;
{const archivedLabel=el('label',null,'check'),archivedInput=el('input');archivedInput.type='checkbox';archivedInput.onchange=()=>{showArchived=archivedInput.checked;renderCards();};archivedLabel.append(archivedInput,document.createTextNode('Ver archivados'));$('count').before(archivedLabel);}
$('optimize-photos').onclick=optimizeExistingPhotos;
$('manage-collections').onclick=()=>{$('collections-panel').hidden=!$('collections-panel').hidden;if(!$('collections-panel').hidden)$('collections-panel').scrollIntoView({behavior:'smooth',block:'start'});};
$('add-collection').onclick=()=>openCollectionEditor();$('close-collection-editor').onclick=closeCollectionEditor;$('cancel-collection').onclick=closeCollectionEditor;$('collection-form').addEventListener('submit',saveCollection);$('collection-editor').addEventListener('cancel',event=>{event.preventDefault();closeCollectionEditor();});
$('login-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button');button.disabled=true;try{await api.login($('email').value,$('password').value);$('password').value='';await showCatalog();}catch(e){notice(e.message);}finally{button.disabled=false;}};
$('forgot-password').onclick=async()=>{const email=$('email').value.trim();if(!email||!$('email').checkValidity()){notice('Escribí primero tu correo.');$('email').focus();return;}const button=$('forgot-password');button.disabled=true;try{await api.requestPasswordReset(email,`${location.origin}${location.pathname}`);notice('Revisá tu correo. El enlace para crear una contraseña dura 60 minutos.');}catch{notice('No se pudo enviar el enlace. Intentá nuevamente en unos minutos.');}finally{button.disabled=false;}};
$('password-form').onsubmit=async e=>{e.preventDefault();const password=$('new-password').value,confirmation=$('confirm-password').value,button=e.target.querySelector('button');if(password.length<8)return notice('La contraseña debe tener al menos 8 caracteres.');if(password!==confirmation)return notice('Las contraseñas no coinciden.');button.disabled=true;try{await api.updatePassword(password);await api.authorize();history.replaceState(null,'',`${location.pathname}${location.search}`);await showCatalog();notice('Contraseña guardada.');}catch(error){notice(error.message||'No se pudo guardar la contraseña. Pedí un enlace nuevo.');}finally{button.disabled=false;}};
$('logout').onclick=async()=>{await api.logout();location.reload();};
async function showCatalog(){await loadCollections();await loadRecords();$('login').hidden=true;$('catalog').hidden=false;$('account').textContent=preview?'Vista previa':api.user?.email||'';$('logout').hidden=preview;if(preview)notice('Vista previa: podés probar los formularios. Publicar está deshabilitado hasta conectar el proyecto y entrar con una cuenta autorizada.');}
(async()=>{try{const [r,modelImagesResponse]=await Promise.all([fetch('catalog-seed.json'),fetch('model-images.json?v=20261103-modelos-seleccionados-01')]);if(!r.ok||!modelImagesResponse.ok)throw new Error('No se pudo cargar el catálogo.');seed=await r.json();modelImagesByProductId=await modelImagesResponse.json();$('categories').replaceChildren(...[...new Set(seed.products.map(p=>p.subcategory).filter(Boolean))].sort().map(s=>{const o=el('option');o.value=s;return o;}));
 if(preview){await showCatalog();return;}if(!api.configured){notice('El panel está preparado. Falta conectar el nuevo proyecto del catálogo.');const link=el('a','Probar el panel en vista previa');link.href='?preview=1';$('notice').append(document.createElement('br'),link);return;}if(await api.acceptPasswordRecovery()){$('login').hidden=false;$('login-form').hidden=true;$('password-form').hidden=false;$('login-description').textContent='Elegí una contraseña de al menos 8 caracteres para recuperar tu acceso.';return;}if(api.user){try{await api.authorize();await showCatalog();return;}catch{}}$('login').hidden=false;
}catch(e){notice(e.message);}})();
