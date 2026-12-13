// Optional local browser check. Inject only the pinned test asset into the
// synthetic browser context, never the app, a real workspace or a release.
import {readFile} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

export async function inspectAccessibility(context,surface,width,theme){
  const directory=process.env.RUNDO_ACCESSIBILITY_TOOL
  assert.ok(directory&&isAbsolute(directory))
  const content=await readFile(join(directory,'node_modules/axe-core/axe.min.js'),'utf8')
  assert.equal(createHash('sha256').update(content).digest('hex'),'880970c081707360e64f34cea25ff91892f5bc95675b0776925b9709dd8a68bb')
  await context.addInitScript({content})
  return async (body,label)=>{
    const result=await body.evaluate(async root=>{
      const doc=root.ownerDocument,w=doc.defaultView
      await doc.fonts.ready
      // A dialog fading from zero opacity has no stable text contrast yet.
      // Do not await infinitely looping status indicators.
      await Promise.allSettled(doc.getAnimations().filter(a=>a.playState==='running'&&
        Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished))
      const report=await w.axe.run(doc,{iframes:false,runOnly:{type:'tag',
        values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}})
      // Check placeholder alpha separately. Composite sRGB colours over the
      // actual parent surfaces. A nonuniform background needs manual review.
      const rgb=css=>{
        const match=/^rgba?\((\d+), (\d+), (\d+)(?:, ([.\d]+))?\)$/.exec(css)
        return match?[+match[1],+match[2],+match[3],Number(match[4]??1)]:null
      }
      const blend=(fg,bg,a)=>fg.slice(0,3).map((v,i)=>a*v+(1-a)*bg[i])
      const lightness=bg=>bg.map(c=>c/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
        .reduce((y,x,i)=>y+x*[.2126,.7152,.0722][i],.05)
      const contrast=el=>{
        const style=w.getComputedStyle(el,'::placeholder'),fg=rgb(style.color),layers=[]
        if(!fg)return
        for(let parent=el;parent;parent=parent.parentElement){
          const layer=w.getComputedStyle(parent),bg=rgb(layer.backgroundColor)
          if(!bg||layer.backgroundImage!=='none'||layer.opacity!=='1')return
          layers.push(bg)
          if(bg[3]===1)break
        }
        if(layers.at(-1)?.[3]!==1)return
        const background=layers.reverse().reduce((b,a)=>blend(a,b,a[3])).slice(0,3)
        const x=lightness(blend(fg,background,fg[3]*Number(style.opacity))),y=lightness(background)
        return Math.max(x,y)/Math.min(x,y)
      }
      const samples=[...doc.querySelectorAll('input[placeholder],textarea[placeholder]')]
        .filter(el=>el.checkVisibility()&&!el.disabled&&!el.closest('[inert]')&&
          (!doc.querySelector('dialog[open]')||el.closest('dialog[open]')))
        .map(contrast)
      const ratios=samples.filter(Number.isFinite)
      return {
        v:report.testEngine.version,ok:report.passes.length,
        review:report.incomplete.map(r=>r.id),
        errors:report.violations.map(r=>[r.id,r.impact,r.nodes.length]),
        ...(report.violations.length?{targets:report.violations.flatMap(r=>r.nodes.map(n=>({
          id:r.id,selector:n.target,checks:n.any.map(c=>[c.id,c.data?.contrastRatio])
        })))}:{}),
        unresolved:samples.length-ratios.length,ratios
      }
    })
    console.log(JSON.stringify({surface,width,theme,label,...result}))
    assert.equal(result.v,'4.10.3')
    assert.deepEqual(result.errors,[])
    assert.ok(result.ratios.every(v=>v>=4.5))
  }
}
