export function dependencyGraph(files:ReadonlyMap<string,string|undefined>):{
  imports(path:string):ReadonlySet<string>
  distance(path:string,changed:ReadonlySet<string>):number
}
