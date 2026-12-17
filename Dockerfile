# Elysium CMS als Container: ein Prozess, Daten und Uploads im Volume /data
# Bauen:   docker build -t elysium-cms .
# Starten: docker run -p 127.0.0.1:4000:4000 --cap-drop ALL --security-opt no-new-privileges:true -v elysium-data:/data elysium-cms

# 1. Abhängigkeiten installieren und die Admin-Oberfläche bauen
FROM node:22-bookworm-slim AS build
# Werkzeuge für native Module (better-sqlite3), falls es für die Plattform keine fertige Version gibt
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY admin/package.json admin/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build \
 && rm -rf node_modules admin/node_modules server/node_modules admin/src admin/i18n admin/scripts server/test

# 2. Nur die Laufzeit-Abhängigkeiten des Servers: was allein die Oberfläche zum Bauen braucht, fliegt raus
FROM node:22-bookworm-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY admin/package.json admin/
RUN npm ci --omit=dev --no-audit --no-fund \
 && node -e "const {execSync}=require('child_process'),fs=require('fs');const ls=w=>new Set(execSync('npm ls --omit=dev --all --parseable -w '+w,{encoding:'utf8'}).split('\\n').filter(Boolean));const admin=ls('@elysium/admin'),server=ls('@elysium/server');let n=0;for(const p of admin)if(!server.has(p)&&p.includes('/node_modules/')){fs.rmSync(p,{recursive:true,force:true});n++}console.log('Nur für die Oberfläche, entfernt:',n)"

# 3. Laufzeit: nur das Nötige, als unprivilegierter Benutzer
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    ELYSIUM_DATA_DIR=/data \
    ELYSIUM_DOCKER=1
WORKDIR /app
# Programmdateien gehören root: Der Server (Benutzer node) kann sie lesen, aber nicht ändern – auch nicht nach einer
# Lücke. Beschreibbar ist nur /data. (Updates mit einem Klick gibt es im Container ohnehin nicht.)
COPY --from=build /app /app
COPY --from=deps /app/node_modules /app/node_modules
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/meta').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/server
CMD ["node", "--import", "tsx", "src/index.ts"]
