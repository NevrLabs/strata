// Positive control: the ambient Bun module declaration is not a use (design L14).
declare module 'bun:sqlite' { // expect: none
  export class Database {
    constructor(location?: string);
  }
}
