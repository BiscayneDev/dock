// A fictional Builder reply for browser tests only. The broken variant starts
// and changes the displayed total, but incorrectly deducts the fixed cost twice.
export function dinner(sponsored,broken=false){
  return `<!doctype html><html lang="en"><head><title>Founder dinner</title>
<meta name="dock-state" content="1">
<style>
*{box-sizing:border-box}
body{margin:0;background:#f9f6ed;color:#18352f;font:15px system-ui;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:640px;padding:clamp(16px,5vw,36px)}
h1{font:normal clamp(32px,7vw,48px) Georgia,serif;letter-spacing:-.04em;margin:0 0 18px}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:16px}
label{font-size:13px}
input{display:block;margin-top:6px;width:100%;border:none;border-bottom:1px solid #84968b;padding:7px 0;background:none;color:inherit;font:500 22px system-ui}
input:focus-visible{outline:2px solid #a13e16;outline-offset:2px}
figure{border-radius:54px;margin:18px 0 12px;padding:15px 9%;background:#163c35;color:#fff6dc;text-align:center}
aside{display:flex;gap:3%;justify-content:center}
i{width:5%;max-width:23px;aspect-ratio:1;border-radius:50%;border:3px double #f7eacf}
i.cover{background:#f7eacf;border-color:#163c35}
figcaption{padding:8px 0;font:italic 20px Georgia,serif}
#seats{display:block;font:42px Georgia,serif}
p{margin:0;display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #d2ccb9;padding:8px 0}
#balance{font-size:26px;font-weight:600}
@media(max-height:500px){main{padding:16px 28px}h1{font-size:34px;margin-bottom:10px}figure{margin:12px 0 8px}p{padding:5px 0}}
</style></head><body><main>
<h1>Founder dinner</h1>
<section>
<label>Paid places<input id="places" type="number" min="1" value="24"></label>
<label>Price ($)<input id="price" type="number" min="0" value="35" data-try="28"></label>
<label>Fixed costs ($)<input id="cost" type="number" min="0" value="540"></label>
${sponsored?'<label>Sponsor ($)<input id="sponsor" type="number" min="0" value="0"></label>':''}
</section>
<figure>
<aside aria-hidden="true"></aside>
<figcaption><output id="seats"></output>paid places to break even</figcaption>
<aside aria-hidden="true"></aside>
</figure>
<p>Ticket revenue <output id="revenue"></output></p>
<p><span id="label">Surplus</span> <output id="balance" data-expect="$132"></output></p>
<small></small>
<script>
const state=window.dockState?.load()??{}
const pick=id=>document.getElementById(id)
const statusLine=document.querySelector('small')
if(!window.dockState)statusLine.textContent='Session only'
function render(edit=false){
  const n=Number(pick('places').value),price=Number(pick('price').value)
  const fixed=Number(pick('cost').value)-Number(pick('sponsor')?.value??0)
  const seats=fixed<=0?0:price>0?Math.ceil(fixed/price):null
  const balance=n*price-fixed${broken?' - (edit?fixed:0)':''}
  pick('seats').value=seats??'Not possible'
  pick('revenue').value='$'+n*price
  pick('label').textContent=balance<0?'Shortfall':'Surplus'
  pick('balance').value='$'+Math.abs(balance)
  const rows=document.querySelectorAll('aside')
  for(const row of rows)row.replaceChildren()
  if(n<=24)for(let i=0;i<n;i++){
    const plate=document.createElement('i')
    if(seats===null||i<seats)plate.className='cover'
    rows[i%2].append(plate)
  }
}
for(const field of document.querySelectorAll('input')){
  field.value=state[field.id]??field.value
  field.oninput=()=>{
    state[field.id]=Number(field.value)
    if(window.dockState?.save(state)===false)statusLine.textContent='Unsaved changes'
    render(true)
  }
}
render()
</script></main></body></html>`
}
