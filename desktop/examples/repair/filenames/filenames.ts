export function documentName(path: string): string {
  return path.split('/').pop() ?? ''
}
