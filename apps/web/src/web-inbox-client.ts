import {createElement as h} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {InboxView,type InboxSection} from './web-inbox-view.ts';
import {PlanStepsView,type PlanStepView,type PlanEdit} from './web-plan-view.ts';

const bridge=Object.freeze({
  mount(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(sections:InboxSection[]){
        flushSync(()=>root.render(h(InboxView,{sections})));
      },
      clear(){
        // Locking must clear identity-scoped data before another token is used.
        flushSync(()=>root.render(null));
      },
    });
  },
  mountPlan(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(steps:PlanStepView[],editable:boolean,edit:PlanEdit){
        flushSync(()=>root.render(h(PlanStepsView,{steps,editable,edit})));
      },
      clear(){flushSync(()=>root.render(null));},
    });
  },
});
Object.defineProperty(globalThis,'rundoInboxView',{value:bridge,configurable:false,writable:false});
