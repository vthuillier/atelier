#!/bin/zsh
# Régénère le code FlatBuffers de la configuration Draw Things (src/providers/drawthings/generated).
# Source : vendor/drawthings/config.fbs (copie officielle de drawthingsai/draw-things-community).
# À relancer seulement si vous mettez à jour config.fbs.
set -euo pipefail
cd "${0:a:h}/.."
TMP=.gen-tmp   # dans le projet, pour que tsc trouve node_modules/flatbuffers
rm -rf "$TMP" && mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT

# Le schéma officiel utilise des attributs maison (primary, indexed) que flatc doit connaître.
{ echo 'attribute "primary"; attribute "indexed";'; cat vendor/drawthings/config.fbs; } > "$TMP/config.fbs"
flatc --ts -o "$TMP/ts" "$TMP/config.fbs"

# Les enums TypeScript ne passent pas le « type stripping » de Node : on compile en JS + .d.ts.
OUT=src/providers/drawthings/generated
rm -rf "$OUT" && mkdir -p "$OUT"
npx tsc "$TMP"/ts/*.ts --outDir "$OUT" --rootDir "$TMP/ts" --module nodenext --moduleResolution nodenext \
  --target es2024 --declaration --skipLibCheck
ls "$OUT"
