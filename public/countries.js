import {esc,icon} from './common.js'
import {countries} from './country-names.js'

// Supplier numbers are local identifiers. Only match complete names and ISO labels.
const key=value=>String(value??'').normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu,'').replace(/&/g,'and').replace(/[\s.'’(),_-]/g,'')
const byName=new Map()
for(const row of countries.split('\n')){
  const [iso,name,...aliases]=row.split('|')
  const entry={iso,name,search:[iso,name,...aliases].join(' ')}
  for(const label of [iso,name,...aliases])byName.set(key(label),entry)
}
byName.set('anycountry',{name:'任意国家',search:'任意国家 ANY_COUNTRY'})
byName.set('任意国家',byName.get('anycountry'))

export const countryName=value=>byName.get(key(value))?.name??value
export const countrySearch=value=>byName.get(key(value))?.search??''

export function countryHtml(value){
  const info=byName.get(key(value))
  if(!info)return esc(value)
  const flag=info.iso
    ?`<svg aria-hidden="true" width="20" height="15"><use href="/flags.svg#${info.iso}"/></svg>`
    :icon('Globe2',16)
  return `<span class="countryLabel">${flag}${esc(info.name)}</span>`
}
