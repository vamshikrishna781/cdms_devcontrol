# Production .NET 8 Dockerfile for Render Free Tier & Self-Hosted Docker Compose
# Build context: repository root (or backend-dotnet/ when split)
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src

COPY backend-dotnet/CadetManagementSystem.Api/CadetManagementSystem.Api.csproj CadetManagementSystem.Api/
RUN dotnet restore CadetManagementSystem.Api/CadetManagementSystem.Api.csproj

COPY backend-dotnet/CadetManagementSystem.Api/ CadetManagementSystem.Api/
RUN dotnet publish CadetManagementSystem.Api/CadetManagementSystem.Api.csproj \
    -c Release \
    -o /app/publish \
    --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS runtime
WORKDIR /app

# Create non-root runtime user and install fonts + curl for CAPTCHA rendering & healthcheck
RUN apt-get update && \
    apt-get install -y --no-install-recommends fonts-dejavu-core curl && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -r dcms && useradd -r -g dcms dcms
COPY --from=build /app/publish .
RUN chown -R dcms:dcms /app
USER dcms

ENV ASPNETCORE_ENVIRONMENT=Production
ENV LOG_FORMAT=json
ENV PORT=5000
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://localhost:${PORT:-5000}/health || exit 1

ENTRYPOINT ["dotnet", "CadetManagementSystem.Api.dll"]
