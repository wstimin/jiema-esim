import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {countries} from '../public/country-names.js'
import {countryHtml,countryName,countrySearch} from '../public/countries.js'

test('previously synced names and Chinese labels resolve to the same local flag',()=>{
  const svg=readFileSync(new URL('../public/flags.svg',import.meta.url),'utf8')
  const flags=new Set([...svg.matchAll(/<symbol id="([A-Z]{2})"/g)].map(m=>m[1]))
  assert.equal(flags.size,250)
  for(const row of countries.split('\n')){
    const [iso,name,...aliases]=row.split('|')
    assert.ok(flags.delete(iso),iso)
    assert.match(name,/\p{Script=Han}/u)
    assert.ok(countryHtml(name).includes('/flags.svg#'+iso+'"'))
    for(const alias of [iso,name,...aliases])assert.equal(countryName(alias),name,alias)
  }
  assert.equal(flags.size,0)
})

test('Chinese, English and alternate country labels are searchable',()=>{
  assert.equal(countryName('Albania'),'阿尔巴尼亚')
  assert.equal(countryName('American_Samoa'),'美属萨摩亚')
  assert.equal(countryName('Cote d’Ivoire'),'科特迪瓦')
  assert.match(countrySearch('United States of America'),/美国/)
  assert.match(countrySearch('美国'),/United States/)
  assert.match(countrySearch('UK'),/英国/)
  assert.match(countryHtml('ANY_COUNTRY'),/Globe2.*任意国家/)
})

test('never infer a country from a supplier number, custom label or partial name',()=>{
  for(const value of ['12','999999','10 次','英国专线','USA VIP','自动分配'])assert.equal(countryHtml(value),value)
  assert.equal(countryHtml('<i>UK</i>'),'&lt;i&gt;UK&lt;/i&gt;')
})
