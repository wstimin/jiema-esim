import {Problem} from './providers.js'

// The original owner remains the only administrator with unrestricted access.
// Keep delegated sessions out of the old owner-only table, including on rollback.
const pages={operations:'settings',finance:'finance',support:'support',viewer:'audit'}
export const owner={name:'admin',role:'owner',id:0,changeRequired:false}
export function accessProfile(user){
  const allowed=user.role==='owner'?null:user.changeRequired?['profile']:[pages[user.role],'profile']
  return {name:user.name,role:user.role,changeRequired:user.changeRequired,allowed}
}
export function permitted(user,action,body){
  if(user.role==='owner'||action==='identity'||action==='password')return true
  if(action==='overview'&&body.view==='profile')return true
  if(user.changeRequired||!Object.hasOwn(pages,user.role))return false
  if(action==='overview')return body.view===pages[user.role]
  if(user.role==='finance')return action==='financeLines'
  return user.role==='operations'&&action==='saveSite'
}
export function openTeam({db,one,all,run,transaction}){
  db.exec(`CREATE TABLE IF NOT EXISTS admin_members(
    id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, role TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1,
    reset INTEGER NOT NULL DEFAULT 1, salt TEXT NOT NULL, hash BLOB NOT NULL,
    created INTEGER NOT NULL, last_login INTEGER
  );
  CREATE TABLE IF NOT EXISTS member_sessions(
    hash TEXT PRIMARY KEY, member INTEGER NOT NULL REFERENCES admin_members(id), expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS member_sessions_id ON member_sessions(member)`)
  const credential=name=>one('SELECT id,name,role,revision,salt,hash FROM admin_members WHERE name=? AND enabled=1',name)
  const list=()=>all(`SELECT id,name,role,enabled,revision,created,last_login,reset,
    (SELECT count(*) FROM member_sessions s WHERE s.member=m.id AND s.expires>?) AS active
    FROM admin_members m ORDER BY id DESC`,Date.now())
  function current(hash){
    const row=one(`SELECT m.id,m.name,m.role,m.reset FROM member_sessions s JOIN admin_members m ON m.id=s.member
      WHERE s.hash=? AND s.expires>? AND m.enabled=1`,hash,Date.now())
    if(!row||!Object.hasOwn(pages,row.role))return null
    return {id:row.id,name:row.name,role:row.role,changeRequired:!!row.reset}
  }
  function grant(record,hash,expires){
    return transaction(()=>{
      const now=Date.now()
      if(!run('UPDATE admin_members SET last_login=? WHERE id=? AND enabled=1 AND revision=?',now,record.id,record.revision).changes)
        throw new Problem('账号已变更，请重新登录')
      run('DELETE FROM member_sessions WHERE expires<=?',now)
      run('INSERT INTO member_sessions VALUES(?,?,?)',hash,record.id,expires)
    })
  }
  function edit(b,secret){
    return transaction(()=>{
      const role=b.role
      if(['create','role'].includes(b.operation)&&!(typeof role==='string'&&Object.hasOwn(pages,role)))
        throw new Problem('请选择有效角色')
      if(b.operation==='create'){
        const name=typeof b.name==='string'?b.name.trim().toLowerCase():''
        if(!/^[a-z][a-z0-9_-]{2,31}$/.test(name)||name===owner.name)
          throw new Problem('账号须以英文字母开头，使用 3 至 32 位字母、数字、短横线或下划线，不能使用 admin')
        if(one('SELECT 1 FROM admin_members WHERE name=?',name))throw new Problem('账号已存在')
        run('INSERT INTO admin_members(name,role,salt,hash,created) VALUES(?,?,?,?,?)',name,role,secret.salt,secret.hash,Date.now())
        return
      }
      const id=Number(b.id)
      const m=one('SELECT id,revision,role,enabled FROM admin_members WHERE id=?',id)
      if(!m||m.revision!==Number(b.revision))throw new Problem('账号信息已变化，请刷新后核对')
      switch(b.operation){
        case 'role':
          if(role===m.role)throw new Problem('请选择不同的角色')
          run('UPDATE admin_members SET role=?,revision=revision+1 WHERE id=?',role,id)
          break
        case 'disable':case 'enable':
          run('UPDATE admin_members SET enabled=?,revision=revision+1 WHERE id=?',Number(b.operation==='enable'),id)
          break
        case 'reset':case 'rotate':
          run('UPDATE admin_members SET salt=?,hash=?,reset=?,revision=revision+1 WHERE id=?',
            secret.salt,secret.hash,Number(b.operation==='reset'),id)
          break
        case 'revoke':
          run('UPDATE admin_members SET revision=revision+1 WHERE id=?',id)
          break
        default:throw new Problem('账号操作无效')
      }
      run('DELETE FROM member_sessions WHERE member=?',id)
    })
  }
  return {list,current,credential,grant,edit,logout:hash=>run('DELETE FROM member_sessions WHERE hash=?',hash)}
}
