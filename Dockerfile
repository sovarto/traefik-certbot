FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm install
COPY src/ ./src/
RUN npm run build

FROM sovarto/certbot-dns-route53:v2.11.0-6 AS dns-route53-sovarto

FROM node:20-alpine

RUN apk add --no-cache certbot python3 py3-pip
# RUN pip3 install --break-system-packages certbot-dns-cloudflare certbot-dns-google
COPY --from=dns-route53-sovarto /opt/certbot/src/plugin/ /opt/certbot/src/dns-route53-sovarto/
RUN pip3 install --break-system-packages /opt/certbot/src/dns-route53-sovarto/

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm install --production
COPY --from=builder /app/dist/ /app/dist/

CMD ["npm", "run", "start"]
