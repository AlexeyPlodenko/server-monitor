# Stage 1: Build
FROM node:26-slim AS builder
WORKDIR /app/
COPY package*.json ./
RUN npm ci --omit=dev

# Stage 2: Runtime
FROM node:26-slim
WORKDIR /app/
# Copy ONLY the built node_modules and your code
COPY --from=builder /app/node_modules/ ./node_modules/

# Create necessary directories for persistence
RUN mkdir -p logs state tests

COPY . .

CMD [ "npm", "start" ]
