import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

// A real pseudo-terminal, with captured grants kept only in this test process.
// Commands and arguments are fixed by the proof, never user-supplied shell text.
export function terminal(args,cwd,env){
  if(!args.length||args.some(v=>!/^[A-Za-z0-9:._-]+$/.test(v)))throw Error('Invalid terminal proof');
  // macOS script(1) requires its own controlling terminal. The standard
  // library PTY works both from a shell and from a pipe-based CI runner.
  const wrapper=`import os,pty,select,sys,signal
pid,fd=pty.fork()
if not pid:
    os.execvp(sys.argv[1],sys.argv[1:])
while True:
    ready=select.select([fd,0],[],[])[0]
    if fd in ready:
        try: data=os.read(fd,4096)
        except OSError: break
        if not data: break
        os.write(1,data)
    if 0 in ready:
        data=os.read(0,4096)
        if not data:
            os.kill(pid,signal.SIGTERM)
            break
        os.write(fd,data)
os.close(fd)
s=os.waitpid(pid,0)[1]
sys.exit(os.WEXITSTATUS(s) if os.WIFEXITED(s) else 1)`;
  const child=spawn('python3',['-I','-S','-c',wrapper,...args],{cwd,env:{...env,TERM:'xterm-256color',CI:'1'},stdio:['pipe','pipe','pipe']});
  const exited=once(child,'close');
  let text='',closed=false;
  child.stdin.on('error',()=>{});
  const collect=s=>{text=(text+s).slice(-18000);};
  child.stdout.setEncoding('utf8').on('data',collect);
  child.stderr.setEncoding('utf8').on('data',collect);
  child.once('close',()=>closed=true);
  const diagnostic=()=>text.replace(/\x1b\[[\d;]*[A-Za-z]/g,'').replace(/#[^\s]+/g,'#…').replace(/[a-f0-9]{12,}/gi,'…')
    .replace(/\d{4} \d{4} \d{4}/g,'…').slice(-300);
  async function wait(pattern,ms=15000){
    const until=Date.now()+ms;
    for(;;){
      const match=pattern.exec(text);
      if(match){text=text.slice(match.index+match[0].length);return match[0];}
      if(closed||Date.now()>until)throw Error('Missing expected terminal state: '+pattern+' '+diagnostic());
      await delay(30);
    }
  }
  function write(s){if(!closed)child.stdin.write(s);}
  async function close(input='q'){
    if(!closed&&input)write(input);
    const timer=setTimeout(()=>child.kill('SIGTERM'),6000);
    try{
      const [code,signal]=await exited;
      if(code!==0)throw Error('CLI did not exit cleanly. '+(signal??code)+' '+diagnostic());
    }finally{clearTimeout(timer);}
  }
  return {write,wait,close};
}
