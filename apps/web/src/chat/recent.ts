type RecentTask=Readonly<{id:string;name:string;status:string;current:boolean}>;
type RecentNode={li:HTMLLIElement;button:HTMLButtonElement;title:HTMLSpanElement;label:HTMLElement};

/** Browser-only keyed list. The server embeds this function directly. IDs and
 * task metadata are never copied into attributes or persistent browser storage. */
export function mountRecent(root:HTMLElement,open:(id:string)=>void){
  const seen=new Map<string,RecentNode>(),doc=root.ownerDocument;
  function create(id:string){
    const li=doc.createElement('li'),button=doc.createElement('button');
    const title=doc.createElement('span'),label=doc.createElement('small');
    button.type='button';
    button.addEventListener('click',()=>{
      if(seen.get(id)?.button===button&&root.contains(button))open(id);
    });
    button.append(title,label);li.append(button);
    const node={li,button,title,label};
    seen.set(id,node);
    return node;
  }
  return function render(items:readonly RecentTask[]){
    const focused=doc.activeElement;
    const hadFocus=focused instanceof HTMLButtonElement&&root.contains(focused);
    const keep=new Set(items.map(item=>item.id));
    for(const [id,node] of seen){
      if(!keep.has(id)){node.li.remove();seen.delete(id);}
    }
    let before=root.firstElementChild;
    for(const {id,name,status,current} of items){
      const node=seen.get(id)??create(id);
      if(node.title.textContent!==name)node.title.textContent=name;
      if(node.label.textContent!==status)node.label.textContent=status;
      if(node.button.getAttribute('aria-current')!==String(current))
        node.button.setAttribute('aria-current',String(current));
      if(node.li!==before)root.insertBefore(node.li,before);
      before=node.li.nextElementSibling;
    }
    // Moving an existing node can drop focus. Never move focus to a different
    // task, even if it now occupies the same list position.
    if(hadFocus&&doc.activeElement!==focused&&root.contains(focused))focused.focus({preventScroll:true});
  };
}
