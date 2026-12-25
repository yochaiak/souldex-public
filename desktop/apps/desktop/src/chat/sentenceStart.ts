import {firstName} from './firstNames'
import {fold,isTitle,light} from './personName'

// The first word of an English sentence has a capital letter in any case. In "Ask
// Dina, not Dana." it is no part of the name, and in "Aunt Dina" it may be one.

const verbs=new Set(('accept insert input means edit rename amend modify revise alter accompany acknowledge act add address adjust admire admit advise agree aim alert allow announce answer apologise apologize applaud apply appoint appreciate approach approve argue arrange arrest ask assign assist assume attach attend avoid award bake bathe beat beg begin believe bill bless blame block book borrow bother brief bring brush build buy call calm cancel care carry catch celebrate change charge chase chat check cheer choose claim clap clean clear climb close coach collect comb come comfort commend compare complain complete compliment concern conduct confirm confuse congratulate connect consider consult contact continue control convince cook copy correct count cover create credit criticise criticize cross cry cure cut dance dare date deal decide decorate defend delay delete deliver demand deny depend describe deserve design destroy develop dial direct disagree discover discuss dismiss disturb divide double doubt drag draw dress drink drive drop dry educate email employ empty enable encourage end engage enjoy enter entertain escape escort evaluate examine excuse exchange exclude expect explain explore express extend face fail fax fear feed feel fetch fight file fill film find finish fire fix flag fly focus follow force forget forgive form forward free freeze frighten gather get give go grab grant greet guard guess guide hand handle hang hate head hear help hide hire hit hold honour honor hope host hug hunt hurry hurt identify ignore imagine impress improve include increase inform inspect inspire instruct insure interrogate interview introduce invest investigate invite involve join joke judge jump keep kick kill kiss knock know label land last laugh launch lead learn leave lend let lie lift light like limit link list listen live load lock look lose love lower mail maintain make manage mark marry match mean measure meet mention message mind miss mix monitor motivate move name need nominate note notice notify nurse obey observe obtain offer open operate order organise organize overlook owe own pack paint pardon park pass pat pause pay permit persuade phone photograph pick ping place plan play point postpone pour praise pray prefer prepare present press pretend prevent print produce promise promote propose protect provide publish pull punish push put question quit quote raise reach read realise realize reassure recall receive recognise recognize recommend record recruit refer refuse register reject release rely remain remember remind remove rent repair repeat replace reply report represent request rescue reserve respect respond rest return reward ride ring rinse roll rub ruin run rush save say scan schedule scold see seek select sell send serve set settle shake share shave ship shout show shut sign sing sit skip sleep smile speak spend split sponsor stand stare start state stay steal stop strike study submit substitute suggest sue suit summon supervise support suppose surprise suspect swap switch take talk tap teach tease telephone tell text think throw tickle tie tip touch track train transfer translate treat trust try turn type understand update upgrade upset urge use value visit vote wait wake walk want warn wash watch wave wear weigh welcome whisper win wish wonder work worry wrap write yell').split(' '))
const remarks=new Set('only even just maybe perhaps also again always never actually apparently basically clearly currently definitely especially eventually evidently exactly finally first firstly formerly fortunately frankly generally hopefully honestly however immediately indeed instead later luckily mainly meanwhile mostly naturally nearly next now obviously occasionally often ok okay originally otherwise possibly preferably presumably previously probably quickly quite rather really recently regardless sadly second secondly seriously simply somehow sometimes soon specifically still suddenly supposedly sure surely therefore third thus today together tomorrow tonight totally truly twice unfortunately unless usually very well whatever whenever wherever whether yesterday yet above across against along among around behind below beneath beside besides between beyond despite down except inside into near off onto opposite out outside over past per round than through throughout till toward towards under underneath unlike up upon via within without another each either neither none several many most much few other same such somebody someone everybody everyone anybody anyone nobody bye goodbye cheers congrats congratulations happy merry oops wow nope yeah yep right wrong incorrect correct mistake correction typo error fyi ps subject attn agreed absolutely thanks please'.split(' '))
const roles=new Set('aunt auntie uncle cousin grandma grandpa grandmother grandfather granny mom mum mommy mummy dad daddy mother father sister brother wife husband son daughter niece nephew baby boy girl friend neighbour neighbor teacher director manager captain colonel president principal plumber babysitter nanny boss assistant secretary student pupil patient guest client customer tenant landlord landlady hostess lawyer attorney colleague partner girlfriend boyfriend bride groom little young poor great good big names letter invitation recipient sender signature title reference recommendation person people family'.split(' '))
const shortened=/'(?:s|m|re|ve|ll|d)$/u,withoutMark=/^(?:im|ive|hes|shes|thats|theyre|youre|theres|heres|whos|its)$/u
const plain=(word='')=>fold(word).replace(/^[^\p{L}]+|[^\p{L}]+$/gu,'')
/** "I'm", "she's" and "im" are a small word with its verb. */
const contracted=(word:string)=>withoutMark.test(word)||shortened.test(word)&&light.has(word.replace(shortened,''))
/** Does this word stand in front of the name? `old` is the other name of the sentence, `exact` a sentence with "instead of". */
function opens([word,...more]:string[],old:string[],exact:boolean):'yes'|'maybe'|undefined{
  const key=plain(word),known=firstName(key),next=plain(more[0]),named=firstName(next)==='name'||isTitle(next),even=more.length<old.length
  if(contracted(key))return 'yes'
  // "Mark Miller, not Mark Brown"
  if(isTitle(key)||known==='name'||key===plain(old[0]))return
  if(light.has(key))return known&&!named?undefined:'yes'
  if(remarks.has(key))return 'yes'
  // "Mark Dana, not Tom" is a request. "Mark Miller, not Tom" can be one.
  if(known)return named&&verbs.has(key)?'yes':!exact&&!even&&(named||verbs.has(key))?'maybe':undefined
  if(verbs.has(key)||/^\p{L}{2,}(?:ing|ed|ly)$/u.test(key)&&(named||!even))return 'yes'
  if(exact)return
  if(roles.has(key)||/(?:ing|ed|ly)$/u.test(key))return 'maybe'
  // A word that no list knows: "Reassign Dina, not Dana." or "Xandra Levi, not Dana."
  return named?even?'maybe':'yes':even?undefined:'maybe'
}
/** How many words stand in front of the name in "Also ask Dina, not Dana", and whether the first word of the name is in doubt. */
export function opening(tokens:string[],old:string[],exact=false):{words:number,doubt:boolean}{
  let words=0
  while(words<tokens.length-1&&opens(tokens.slice(words),old,exact)==='yes')words++
  // "Exactly, not Dana."
  if(tokens.length===1){
    const key=plain(tokens[0])
    return {words,doubt:!exact&&(contracted(key)||!firstName(key)&&(remarks.has(key)||verbs.has(key)||roles.has(key)||/(?:ing|ed|ly)$/u.test(key)))}
  }
  return {words,doubt:!words&&opens(tokens,old,exact)==='maybe'}
}
