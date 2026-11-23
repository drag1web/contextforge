import type ts from "typescript";
import { createGenuineTypeScriptParserCustodian } from "../adapters/extraction/genuineTypeScriptParserAdmission.js";
import { credentialAssignmentMatches, hasOpaqueCredentialMarker, isSecretLikeSemanticLiteral } from "../domain/semanticLiteralSafety.js";

export interface ModuleObservation {
  specifier: string;
  binding?: string;
  exportedAs?: string;
  typeOnly?: true;
  usedBinding?: true;
  kind: "import" | "require" | "re_export";
  line: number;
}

export interface ProtocolObservation {
  protocol: "http" | "http_prefix" | "electron_ipc" | "desktop_bridge" | "child_message";
  direction: "send" | "receive";
  key: string;
  line: number;
}

export interface SourceSyntax {
  imports: ModuleObservation[];
  exports: Map<string, number>;
  tokens: Map<string, number>;
  protocols: ProtocolObservation[];
  truncated: boolean;
}

export function createDependencySyntaxReader() {
  const custodian = createGenuineTypeScriptParserCustodian();
  const { session, custody } = custodian.admit();
  const p = custodian.capabilities(session, custody);
  const K = p.SyntaxKind;
  const isObject = (node?: ts.Node): node is ts.ObjectLiteralExpression => node?.kind === K.ObjectLiteralExpression;
  const name = (node?: ts.Node) => node &&
    (p.isIdentifier(node) || p.isStringLiteralLike(node) || node.kind === K.PrivateIdentifier)
    ? (node as ts.Identifier | ts.StringLiteral).text : undefined;
  const literal = (node?: ts.Node) => node && p.isStringLiteralLike(node) ? node.text : undefined;
  const safe = (value: string | undefined): value is string => Boolean(value && value.length <= 240 &&
    !/[\p{Cc}\p{Cf}]/u.test(value) && !isSecretLikeSemanticLiteral(value));
  function property(node: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
    return node.properties.flatMap(prop => prop.kind === K.PropertyAssignment && name(prop.name) === key
      ? [(prop as ts.PropertyAssignment).initializer] : [])[0];
  }
  function source(file: string, text: string) {
    const extension = file.split(".").at(-1)?.toLowerCase();
    const kind = extension === "tsx" ? p.ScriptKind.TSX : extension === "jsx" ? p.ScriptKind.JSX :
      extension === "json" ? p.ScriptKind.JSON : /^(?:[cm]?ts)$/u.test(extension ?? "") ? p.ScriptKind.TS : p.ScriptKind.JS;
    const ast = p.createSourceFile(file, text, p.ScriptTarget.Latest, true, kind);
    return (ast as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length ? null : ast;
  }
  function readAliases(file: string, text: string) {
    const ast = source(file, text);
    const node = (ast?.statements[0] as ts.ExpressionStatement | undefined)?.expression;
    if (!isObject(node) || property(node, "extends")) return null;
    const options = property(node, "compilerOptions");
    if (!isObject(options)) return null;
    const baseUrl = literal(property(options, "baseUrl")) ?? ".";
    const paths = property(options, "paths");
    if (!isObject(paths) || !safe(baseUrl)) return null;
    const aliases = new Map<string, string[]>();
    for (const prop of paths.properties.slice(0, 32)) {
      const key = name(prop.name);
      if (!safe(key) || prop.kind !== K.PropertyAssignment) continue;
      const value = (prop as ts.PropertyAssignment).initializer;
      if (value.kind !== K.ArrayLiteralExpression) continue;
      const choices = (value as ts.ArrayLiteralExpression).elements.map(literal);
      if (choices.length && choices.length <= 8 && choices.every(safe)) aliases.set(key, choices);
    }
    return { baseUrl, aliases };
  }
  function read(file: string, text: string, restricted = false): SourceSyntax | null {
    const ast = source(file, text);
    if (!ast) return null;
    const result: SourceSyntax = { imports: [], exports: new Map(), tokens: new Map(), protocols: [], truncated: false };
    const line = (n: ts.Node) => ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1;
    const functionNodes: Array<{name: string; params: readonly ts.ParameterDeclaration[]; body: ts.Node}> = [];
    const protocol = (kind: ProtocolObservation["protocol"], direction: ProtocolObservation["direction"], key: string | undefined, n: ts.Node) => {
      if (!safe(key)) return;
      if (result.protocols.length < 160) result.protocols.push({protocol:kind,direction,key,line:line(n)});
      else result.truncated = true;
    };
    const declaredBindings=new Map<ModuleObservation,string>();
    const imported = (kind: ModuleObservation["kind"], n: ts.Node, specifier?: string, binding?: string, exportedAs?: string, typeOnly=false, localBinding?:string) => {
      if (!safe(specifier)) return;
      if (result.imports.length < 96) {
        const item:ModuleObservation={kind,specifier,binding,exportedAs,line:line(n),...(typeOnly&&{typeOnly:true})};
        result.imports.push(item);
        if(localBinding&&!typeOnly&&!restricted)declaredBindings.set(item,localBinding);
      }
      else result.truncated = true;
    };
    function pathOf(expression: ts.Expression): string[] {
      if (p.isPropertyAccessExpression(expression)) return [...pathOf(expression.expression), expression.name.text];
      if (expression.kind === K.ThisKeyword) return ["this"];
      const label = name(expression);
      return label ? [label] : [];
    }
    const nodes: ts.Node[] = [];
    function visit(node: ts.Node, depth: number) {
      if (depth > 100 || nodes.length >= 30_000) { result.truncated = true; return; }
      nodes.push(node);
      p.forEachChild(node, child => { visit(child,depth+1); });
    }
    visit(ast,0);
    const usedNames=new Map<string,number>();
    if (restricted) {
      if (result.truncated || hasOpaqueCredentialMarker(text) ||
        /-----BEGIN [A-Z ]*PRIVATE KEY-----|[a-z][a-z0-9+.-]*:\/\/[^/\s]+:[^@\s]+@/iu.test(text)) return null;
      const assignments = [...credentialAssignmentMatches(text)];
      if (!assignments.length || assignments.length > 48) return null;
      function runtimeReference(node: ts.Expression | undefined): boolean {
        if (!node) return false;
        if (p.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
        if (p.isPropertyAccessExpression(node)) return runtimeReference(node.expression);
        return p.isCallExpression(node) && p.isIdentifier(node.expression) && node.arguments.length === 0;
      }
      const proven = new Set<number>();
      for (const node of nodes) {
        let key: ts.Node | undefined;
        let rhs: ts.Expression | undefined;
        if (node.kind === K.VariableDeclaration || node.kind === K.PropertyAssignment) {
          const assignment = node as ts.VariableDeclaration | ts.PropertyAssignment;
          key = assignment.name;
          rhs = assignment.initializer;
        } else if (node.kind === K.BinaryExpression) {
          const assignment = node as ts.BinaryExpression;
          if (assignment.operatorToken.kind !== K.EqualsToken) continue;
          key = p.isPropertyAccessExpression(assignment.left) ? assignment.left.name : assignment.left;
          rhs = assignment.right;
        }
        if (!key || !(p.isIdentifier(key) || key.kind === K.PrivateIdentifier) || !runtimeReference(rhs)) continue;
        proven.add(key.getStart(ast) + (key.kind === K.PrivateIdentifier ? 1 : 0));
      }
      if (!assignments.every(match => proven.has(match.index!))) return null;
    }
    for (const node of nodes) {
      if (p.isFunctionDeclaration(node) || p.isMethodDeclaration(node)) {
        const label = name(node.name);
        if (label && node.body) functionNodes.push({name:label,params:node.parameters,body:node.body});
      }
      if (node.kind === K.VariableDeclaration) {
        const value = node as ts.VariableDeclaration, label = name(value.name), init = value.initializer;
        if (label && init && (p.isArrowFunction(init) || p.isFunctionExpression(init))) {
          functionNodes.push({name:label,params:init.parameters,body:init.body});
        }
      }
    }
    type Direction = ProtocolObservation["direction"];
    const wrappers = new Map<string,{type:"electron_ipc"|"child_message";direction:Direction;position:number}>();
    const httpWrappers=new Map<string,{position:number;method:string}>();
    for (const fn of functionNodes) {
      // A wrapper has to forward its own parameter to a recognized call in
      // its body. A shared name or literal in another scope is insufficient.
      let matches = 0;
      let visits = 0;
      let witness: {type:"electron_ipc"|"child_message";direction:Direction;position:number} | undefined;
      const http:Array<{position:number;method:string}> = [];
      function visitWrapper(node: ts.Node) {
        if (++visits>2500) return;
        if (p.isCallExpression(node)) {
          const receiver = pathOf(node.expression).join(".");
          if (receiver === "ipcRenderer.invoke" || receiver === "ipcMain.handle") {
            const param = fn.params.findIndex(p => name(p.name) === name(node.arguments[0]));
            if (param >= 0 && name(node.arguments[0])) {
              matches++;
              witness = {type:"electron_ipc",direction:receiver === "ipcMain.handle"?"receive":"send",position:param};
            }
          } else if (receiver === "child.send" && isObject(node.arguments[0])) {
            const payload = node.arguments[0];
            const type = name(property(payload,"type")) ??
              name(payload.properties.find(prop => prop.kind === K.ShorthandPropertyAssignment && name(prop.name) === "type")?.name);
            const param = fn.params.findIndex(p=>name(p.name)===type);
            if (type && param>=0) { matches++; witness={type:"child_message",direction:"send",position:param}; }
          } else if (receiver.endsWith(".request") && isObject(node.arguments[0])) {
            const pathArgument=name(property(node.arguments[0],"path"));
            const method=property(node.arguments[0],"method");
            const position=fn.params.findIndex(param=>pathArgument&&name(param.name)===pathArgument);
            if(position>=0&&method?.kind===K.BinaryExpression) {
              const binary=method as ts.BinaryExpression;
              const fallback=literal(binary.right);
              if(binary.operatorToken.kind===K.QuestionQuestionToken&&fallback==="GET") http.push({position,method:fallback});
            }
          } else if(receiver==="fetch"&&node.arguments[0]?.kind===K.TemplateExpression) {
            const target=node.arguments[0] as ts.TemplateExpression;
            const parts=target.templateSpans;
            const final=parts.at(-1);
            const prefix=parts.at(-2)?.literal.text;
            const resource=name(final?.expression);
            if(/^http:\/\/127\.0\.0\.1:$/u.test(target.head.text)&&parts.length===2&&
                final?.literal.text===""&&fn.params.some(param=>resource&&name(param.name)===resource)&&
                prefix&&/^\/[a-z][a-z0-9-]{1,24}$/u.test(prefix))protocol("http_prefix","send",prefix,node);
          }
        }
        p.forEachChild(node,visitWrapper);
      }
      visitWrapper(fn.body);
      if (matches === 1 && witness && functionNodes.filter(other=>other.name===fn.name).length===1) wrappers.set(fn.name,witness);
      if (http.length===1&&functionNodes.filter(other=>other.name===fn.name).length===1)httpWrappers.set(fn.name,http[0]!);
    }
    const childHandlers = new Set<ts.Node>();
    const declaredRequire = functionNodes.some(fn=>fn.name==="require"||fn.params.some(p=>name(p.name)==="require")) ||
      nodes.some(node=>node.kind===K.VariableDeclaration&&name((node as ts.VariableDeclaration).name)==="require");
    for (const node of nodes) {
      const token = name(node) ?? literal(node);
      if(!restricted&&p.isIdentifier(node))usedNames.set(node.text,(usedNames.get(node.text)??0)+1);
      if (!restricted && safe(token) && /^[\p{L}\p{N}_$-]{3,80}$/u.test(token) && result.tokens.size<1000 && !result.tokens.has(token)) result.tokens.set(token,line(node));
      if (p.isImportDeclaration(node)) {
        const specifier = literal(node.moduleSpecifier), clause = node.importClause;
        if (clause?.name) imported("import",clause.name,specifier,"default",undefined,clause.isTypeOnly,clause.name.text);
        const bindings = clause?.namedBindings;
        if (bindings && p.isNamedImports(bindings)) {
          for (const item of bindings.elements) imported("import",item,specifier,item.propertyName?.text??item.name.text,undefined,
              clause?.isTypeOnly||item.isTypeOnly,item.name.text);
        } else if (!clause?.name || bindings) imported("import",node,specifier,undefined,undefined,clause?.isTypeOnly);
      } else if (p.isExportDeclaration(node)) {
        const specifier=literal(node.moduleSpecifier);
        if (node.exportClause && p.isNamedExports(node.exportClause)) {
          for (const item of node.exportClause.elements) {
            if (specifier) imported("re_export",item,specifier,item.propertyName?.text??item.name.text,item.name.text,
              item.isTypeOnly||node.isTypeOnly);
            else result.exports.set(item.name.text,line(item));
          }
        } else if (specifier) imported("re_export",node,specifier,undefined,undefined,node.isTypeOnly);
      } else if (p.isExportAssignment(node)) result.exports.set("default",line(node));
      else if (p.canHaveModifiers(node)) {
        const mods = p.getModifiers(node);
        if (mods?.some(m=>m.kind===K.ExportKeyword)) {
          const publicName = mods.some(m=>m.kind===K.DefaultKeyword) ? "default" : name((node as ts.NamedDeclaration).name);
          if (publicName) result.exports.set(publicName,line(node));
          if (p.isVariableStatement(node)) for (const decl of node.declarationList.declarations) {
            const label=name(decl.name);
            if (label) result.exports.set(label,line(decl));
          }
        }
      }
      if (p.isPropertyAccessExpression(node) && !p.isPropertyAccessExpression(node.parent)) {
        const parts=pathOf(node);
        if (parts[0]==="window" && parts.length>=3) protocol("desktop_bridge","send",parts.slice(1).join("."),node);
      }
      if (!p.isCallExpression(node)) continue;
      const parts=pathOf(node.expression), callee=parts.join("."), member=parts.at(-1)??"", param=literal(node.arguments[0]);
      if (callee==="require"&&!declaredRequire&&node.arguments.length===1) imported("require",node,param);
      if (node.expression.kind===K.ImportKeyword&&node.arguments.length===1) imported("import",node,param);
      if (callee==="contextBridge.exposeInMainWorld" && safe(param) && isObject(node.arguments[1])) {
        function bridge(obj: ts.ObjectLiteralExpression, prefix: string, depth: number) {
          if (depth>4) return;
          for (const prop of obj.properties.slice(0,80)) {
            const label=name(prop.name);
            if (!label || prop.kind!==K.PropertyAssignment) continue;
            const value=(prop as ts.PropertyAssignment).initializer, key=prefix+"."+label;
            if (isObject(value)) bridge(value,key,depth+1);
            else if (p.isArrowFunction(value)||p.isFunctionExpression(value)) protocol("desktop_bridge","receive",key,prop);
          }
        }
        bridge(node.arguments[1],param,0);
      }
      if (callee==="ipcRenderer.invoke" || callee==="ipcMain.handle") {
        protocol("electron_ipc",callee==="ipcMain.handle"?"receive":"send",param,node);
      } else {
        const wrapper=parts.length===1||parts[0]==="this"?wrappers.get(member):undefined;
        if (wrapper) protocol(wrapper.type,wrapper.direction,literal(node.arguments[wrapper.position]),node);
      }
      if (callee==="process.on" && param==="message" && node.arguments[1]) childHandlers.add(node.arguments[1]);
      const method=member.toUpperCase();
      const httpVerb=/^(?:GET|POST|PATCH|PUT|DELETE|HEAD)$/u;
      if (/^(?:app|router)$/u.test(parts[0]??"") && httpVerb.test(method) && param?.startsWith("/") && node.arguments.length>=2) {
        protocol("http","receive",method+" "+param,node);
      } else if (callee==="fetch" && param?.startsWith("/")) {
        const options=node.arguments[1];
        const verb=isObject(options)?literal(property(options,"method"))??"GET":options===undefined?"GET":undefined;
        if (verb&&httpVerb.test(verb)) protocol("http","send",verb+" "+param,node);
      } else if (parts.length===1 && /request|fetch|http/iu.test(member) && param&&httpVerb.test(param)) {
        const target=literal(node.arguments[1]);
        if (target?.startsWith("/")) protocol("http","send",param+" "+target,node);
      } else if(parts.length===1) {
        const wrapper=httpWrappers.get(member);
        const target=wrapper&&literal(node.arguments[wrapper.position]);
        if(wrapper&&target?.startsWith("/")&&node.arguments.length===wrapper.position+1) {
          protocol("http","send",wrapper.method+" "+target,node);
        }
      }
    }
    for (const node of nodes) {
      if (node.kind!==K.BinaryExpression) continue;
      const expression=node as ts.BinaryExpression;
      if (expression.operatorToken.kind!==K.EqualsEqualsEqualsToken || !p.isPropertyAccessExpression(expression.left) ||
          expression.left.name.text!=="type") continue;
      for (let parent: ts.Node|undefined=node.parent; parent; parent=parent.parent) {
        if (childHandlers.has(parent)) {
          protocol("child_message","receive",literal(expression.right),node);
          break;
        }
      }
    }
    // An occurrence beyond the import is a ranking hint, not binding or ownership proof.
    for(const [item,label] of declaredBindings)if((usedNames.get(label)??0)>1)item.usedBinding=true;
    if (restricted) result.exports.clear();
    return result;
  }
  return {read,readAliases,close:()=>custodian.revoke(session,custody)};
}
