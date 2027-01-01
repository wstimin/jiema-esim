import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {navigation,pages,sections} from '../public/admin-navigation.js'
import {accessProfile,owner,permitted} from '../team.js'
import {allowed} from '../updates.js'

const routeKeys=({groups})=>groups.flatMap(([,items])=>items.map(([key])=>key))

test('navigation and headings use the same unique keys and shipped icons',()=>{
  const entries=sections.flatMap(([,items])=>items)
  const icons=readFileSync(new URL('../public/i.svg',import.meta.url),'utf8')
  assert.equal(entries.length,Object.keys(pages).length)
  for(const [key,icon,title] of entries){
    assert.match(key,/^[a-z]+$/)
    assert(icons.includes('id="'+icon+'"'),icon)
    assert(title)
  }
  assert(allowed('public/admin-navigation.js'))
  const profile=accessProfile(owner)
  const visible=routeKeys(navigation(profile,'home'))
  assert.equal(visible.length,20)
  for(const key of visible)assert.equal(navigation(profile,key).key,key)
  for(const key of ['profile','support','constructor','__proto__','not-a-page',''])assert.equal(navigation(profile,key).key,'home')
})

for(const [role,landing] of Object.entries({finance:'finance',operations:'settings',support:'support',viewer:'audit'})){
  test(role+' navigation matches server grants, including password change and inaccessible deep links',()=>{
    for(const changeRequired of [false,true]){
      const account={name:'test',role,changeRequired}
      const profile=accessProfile(account)
      const keys=changeRequired?['profile']:[landing,'profile']
      for(const key of [...Object.keys(pages),'','unknown','constructor']){
        const route=navigation(profile,key)
        assert.deepEqual(routeKeys(route),keys)
        assert.equal(route.key,keys.includes(key)?key:keys[0])
        assert.equal(permitted(account,'overview',{view:route.key}),true)
      }
    }
  })
}
test('navigation with no role or grants fails closed',()=>{
  for(const data of [{},{role:'viewer',allowed:[]},{role:'unassigned',allowed:null}])
    assert.throws(()=>navigation(data,'settings'),/没有可访问页面/)
})
