//! Local, task-scoped proxy configuration for media link handling and downloads.
use crate::config::STORE_FILENAME;
use eyre::{bail, eyre, Result};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

const CONFIG_KEY: &str = "network.mediaProxy";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaProxyConfig {
    pub enabled: bool,
    pub protocol: String,
    pub host: String,
    pub port: String,
}

impl Default for MediaProxyConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            protocol: "http".to_string(),
            host: String::new(),
            port: String::new(),
        }
    }
}

impl MediaProxyConfig {
    fn validated(&self) -> Result<Self> {
        let value = Self {
            enabled: self.enabled,
            protocol: self.protocol.trim().to_ascii_lowercase(),
            host: self.host.trim().to_string(),
            port: self.port.trim().to_string(),
        };
        if !matches!(value.protocol.as_str(), "http" | "socks5") {
            bail!("网络代理协议无效，请选择 HTTP 或 SOCKS5");
        }
        if value.enabled || !value.host.is_empty() {
            parse_ip(&value.host)?;
        }
        if value.enabled || !value.port.is_empty() {
            parse_port(&value.port)?;
        }
        Ok(value)
    }

    /// A disabled proxy explicitly means direct access, even when the OS has a proxy.
    pub fn proxy_url(&self) -> Result<Option<String>> {
        let value = self.validated()?;
        if !value.enabled {
            return Ok(None);
        }
        let address = SocketAddr::new(parse_ip(&value.host)?, parse_port(&value.port)?);
        Ok(Some(format!("{}://{address}", value.protocol)))
    }
}

fn parse_ip(host: &str) -> Result<IpAddr> {
    host.parse()
        .map_err(|_| eyre!("网络代理地址无效，请填写 IPv4 或 IPv6 地址，不包含协议或账号密码"))
}

fn parse_port(port: &str) -> Result<u16> {
    if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        bail!("网络代理端口无效，请填写 1–65535 的整数");
    }
    port.parse::<u16>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or_else(|| eyre!("网络代理端口无效，请填写 1–65535 的整数"))
}

/// Read one snapshot; invalid persisted data must not silently become direct access.
pub fn load(app: &AppHandle) -> Result<MediaProxyConfig> {
    let store = app
        .store(STORE_FILENAME)
        .map_err(|_| eyre!("无法读取网络代理配置，请在设置中重新保存"))?;
    let config = match store.get(CONFIG_KEY) {
        None => MediaProxyConfig::default(),
        Some(value) => serde_json::from_value(value).map_err(|_| eyre!("网络代理配置无效，请在设置中重新保存"))?,
    };
    config.validated()
}

#[tauri::command]
pub fn media_proxy_settings(app: AppHandle) -> Result<MediaProxyConfig> {
    load(&app)
}

#[tauri::command]
pub fn media_proxy_save(app: AppHandle, config: MediaProxyConfig) -> Result<MediaProxyConfig> {
    let config = config.validated()?;
    let value = serde_json::to_value(&config).map_err(|_| eyre!("无法保存网络代理配置，请重试"))?;
    let store = app.store(STORE_FILENAME).map_err(|_| eyre!("无法保存网络代理配置，请重试"))?;
    let previous = store.get(CONFIG_KEY);
    store.set(CONFIG_KEY, value);
    if store.save().is_err() {
        // Keep the in-memory store consistent with the last successfully saved settings.
        match previous {
            Some(value) => store.set(CONFIG_KEY, value),
            None => {
                store.delete(CONFIG_KEY);
            }
        }
        bail!("无法保存网络代理配置，请重试");
    }
    Ok(config)
}

#[cfg(test)]
#[path = "media_proxy_tests.rs"]
mod tests;
