import {createElement,type ComponentPropsWithoutRef} from 'react';

/** Native button semantics with a scope-limited Tailwind-compiled appearance. */
export function WorkspaceAction({children,...props}:Omit<ComponentPropsWithoutRef<'button'>,'className'|'type'>){
  return createElement('button',{...props,type:'button',className:'rundo-action'},children);
}
