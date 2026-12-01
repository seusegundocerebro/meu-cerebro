#!/usr/bin/env node
// Atualiza os arquivos do kit (comandos, mapa, pacotes, README) com a versão do GitHub
// sem tocar nas notas da pessoa. Funciona também quando o histórico do kit foi refeito
// (quando o "git pull --ff-only" falha por divergência).
//
// Garantias:
// - nada em notas/ é criado, alterado ou apagado;
// - arquivo que o git não rastreia (fora do kit) nunca é tocado;
// - a seção "Sobre a pessoa" do CLAUDE.md é mantida;
// - antes de mexer, guarda cópia do que a pessoa tinha mudado em .cerebro/antes-de-atualizar-<data>/
//   e um ponteiro git "cerebro-antes-<data>" para a versão anterior.
// Uso: node .claude/skills/pacotes/atualizar.js

"use strict";
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SECAO = "## Sobre a pessoa";
const PROTEGIDOS = new Set(["notas", "CLAUDE.md", ".cerebro", ".git"]);

function git(args, opts = {}) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", opts.quiet ? "ignore" : "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}
function tenta(args) {
  try {
    return git(args, { quiet: true });
  } catch {
    return null;
  }
}
function sair(msg, codigo = 1) {
  console.log(msg);
  process.exit(codigo);
}

// Lista arquivos (caminho relativo) e o hash do conteúdo, recursivo.
function fotografar(dir) {
  const mapa = new Map();
  if (!fs.existsSync(dir)) return mapa;
  const andar = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) andar(p);
      else if (e.isFile())
        mapa.set(
          p,
          crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex"),
        );
    }
  };
  andar(dir);
  return mapa;
}

function secaoPessoa(texto) {
  if (texto == null) return null;
  const i = texto.indexOf(SECAO);
  return i < 0 ? null : texto.slice(i);
}
function ehModelo(secao) {
  if (!secao) return true;
  const corpo = secao
    .slice(SECAO.length)
    .replace(/_\(o `\/setup` preenche aqui[^\n]*\)_/, "")
    .trim();
  return corpo === "";
}
function trocarSecao(textoNovo, secao) {
  const i = textoNovo.indexOf(SECAO);
  if (i < 0) return textoNovo.replace(/\s*$/, "\n\n") + secao;
  return textoNovo.slice(0, i) + secao;
}

// ---------------------------------------------------------------------------
const raiz = tenta(["rev-parse", "--show-toplevel"]);
if (!raiz)
  sair(
    "Esta pasta não é uma cópia do kit baixada pelo git. Baixe de novo pelo README (git clone) numa pasta nova e traga suas notas da pasta notas/ antiga.",
  );
process.chdir(raiz.trim());

if (!tenta(["remote", "get-url", "origin"])) {
  git([
    "remote",
    "add",
    "origin",
    "https://github.com/seusegundocerebro/meu-cerebro.git",
  ]);
}

try {
  git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
} catch (e) {
  sair(
    "Não consegui baixar a versão nova (sem internet ou o GitHub não respondeu). Nada foi mudado. Tente de novo daqui a pouco.\n" +
      String(e.stderr || e.message).trim(),
  );
}

const novo = git(["rev-parse", "refs/remotes/origin/main"]).trim();
const velho = tenta(["rev-parse", "--verify", "-q", "HEAD"]);
const antigo = velho ? velho.trim() : null;

if (antigo === novo) {
  sair("O kit já está na versão mais nova. Nada foi mudado.", 0);
}

const refeito = antigo
  ? tenta(["merge-base", "--is-ancestor", antigo, novo]) === null
  : true;

const notasAntes = fotografar("notas");
const carimbo = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace("T", "-")
  .slice(0, 15);
const pastaBackup = path.join(".cerebro", "antes-de-atualizar-" + carimbo);

// 1) Cópia de segurança do que a pessoa mudou em arquivo rastreado (CLAUDE.md sempre).
const mudados = new Set(["CLAUDE.md"]);
{
  // -z: nome com acento vem cru; em renomeação o nome antigo vem no item seguinte.
  const itens = git(["status", "--porcelain", "-z", "--untracked-files=no"]).split("\0");
  for (let i = 0; i < itens.length; i++) {
    const item = itens[i];
    if (!item) continue;
    mudados.add(item.slice(3));
    if (item[0] === "R" || item[0] === "C") i++;
  }
}
let copiados = 0;
for (const p of mudados) {
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
  const destino = path.join(pastaBackup, p);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.copyFileSync(p, destino);
  copiados++;
}
if (antigo) tenta(["branch", "-f", "cerebro-antes-" + carimbo, antigo]);

// 2) "Sobre a pessoa": do CLAUDE.md atual; se estiver vazio, procura num stash antigo
//    (o /pacotes antigo guardava o CLAUDE.md com git stash e não devolvia).
const claudeAtual = fs.existsSync("CLAUDE.md")
  ? fs.readFileSync("CLAUDE.md", "utf8")
  : null;
let secao = secaoPessoa(claudeAtual);
let veioDoStash = null;
if (ehModelo(secao)) {
  const stashes = (tenta(["stash", "list", "--format=%gd"]) || "")
    .split("\n")
    .filter(Boolean);
  for (const s of stashes) {
    const t = tenta(["show", s + ":CLAUDE.md"]);
    const sec = secaoPessoa(t);
    if (!ehModelo(sec)) {
      secao = sec;
      veioDoStash = s;
      break;
    }
  }
}
let outrasMudancasNoClaude = false;
if (claudeAtual != null && antigo) {
  const original = tenta(["show", antigo + ":CLAUDE.md"]);
  if (original != null) {
    const semSecao = (t) => {
      const i = t.indexOf(SECAO);
      return (i < 0 ? t : t.slice(0, i)).replace(/\r\n/g, "\n").trimEnd();
    };
    outrasMudancasNoClaude = semSecao(claudeAtual) !== semSecao(original);
  }
}

// 3) Aponta o git para a versão nova SEM mexer em nenhum arquivo da pasta.
git(["reset", "--quiet", "--mixed", novo]);

// 4) Arquivos do kit = tudo que a versão nova rastreia na raiz, menos notas/ e CLAUDE.md.
const topo = git(["ls-tree", "-z", "--name-only", novo])
  .split("\0")
  .filter((n) => n && !PROTEGIDOS.has(n));
git(["checkout", novo, "--", ...topo]);

// 5) Arquivo do kit que saiu da versão nova: apaga só se a pessoa nunca mexeu nele.
let removidos = 0,
  mantidos = [];
if (antigo) {
  const listar = (rev) =>
    new Set(
      git(["ls-tree", "-r", "-z", "--name-only", rev]).split("\0").filter(Boolean),
    );
  const naNova = listar(novo);
  const pastas = new Set();
  for (const p of listar(antigo)) {
    const primeiro = p.split("/")[0];
    if (naNova.has(p) || PROTEGIDOS.has(primeiro) || !fs.existsSync(p))
      continue;
    const blobAntigo = tenta(["rev-parse", antigo + ":" + p]);
    const blobAqui = tenta(["hash-object", "--", p]);
    if (blobAntigo && blobAqui && blobAntigo.trim() === blobAqui.trim()) {
      fs.unlinkSync(p);
      removidos++;
      pastas.add(path.dirname(p));
    } else {
      mantidos.push(p);
    }
  }
  for (const d of [...pastas].sort((a, b) => b.length - a.length)) {
    let atual = d;
    while (atual && atual !== "." && !PROTEGIDOS.has(atual.split("/")[0])) {
      try {
        if (fs.readdirSync(atual).length) break;
        fs.rmdirSync(atual);
      } catch {
        break;
      }
      atual = path.dirname(atual);
    }
  }
}

// 6) CLAUDE.md novo com o "Sobre a pessoa" de antes.
const claudeNovo = git(["show", novo + ":CLAUDE.md"]);
fs.writeFileSync(
  "CLAUDE.md",
  ehModelo(secao) ? claudeNovo : trocarSecao(claudeNovo, secao),
);

// 7) Conferência: notas/ tem de estar idêntica.
const notasDepois = fotografar("notas");
let iguais = notasAntes.size === notasDepois.size;
if (iguais)
  for (const [p, h] of notasAntes)
    if (notasDepois.get(p) !== h) {
      iguais = false;
      break;
    }

const total = notasDepois.size;
const linhas = [];
linhas.push(
  refeito
    ? "Kit atualizado. O kit tinha sido refeito no GitHub, então alinhei só os arquivos do kit com a versão nova."
    : "Kit atualizado para a versão nova.",
);
linhas.push(
  iguais
    ? `Suas notas ficaram intactas: ${total} arquivo(s) em notas/, nenhum mudou.`
    : "ATENÇÃO: algo em notas/ mudou durante a atualização. Nada foi apagado do backup; confira a pasta " +
        pastaBackup +
        ".",
);
if (!ehModelo(secao))
  linhas.push(
    '"Sobre a pessoa" mantido no CLAUDE.md' +
      (veioDoStash ? ` (recuperado de ${veioDoStash}).` : "."),
  );
if (outrasMudancasNoClaude)
  linhas.push(
    "Você tinha mudado outras partes do CLAUDE.md; a versão antiga inteira está em " +
      path.join(pastaBackup, "CLAUDE.md") +
      ".",
  );
if (removidos)
  linhas.push(
    `${removidos} arquivo(s) do kit que não existem mais na versão nova saíram da pasta pacotes/ ou dos comandos. Eram cópias originais do kit, sem mudança sua; nenhuma nota sua em notas/ foi tocada.`,
  );
if (mantidos.length)
  linhas.push(
    `${mantidos.length} arquivo(s) antigo(s) do kit que você editou ficaram onde estavam.`,
  );
linhas.push(`Cópia de segurança do que você tinha mudado: ${pastaBackup} (${copiados} arquivo(s)).${antigo ? ` A versão anterior inteira do kit fica guardada no git como cerebro-antes-${carimbo}.` : ""}`);
linhas.push("Se o mapa estiver aberto, feche e abra de novo com /mapa.");
console.log(linhas.join("\n"));
process.exit(iguais ? 0 : 3);
