use std::fs;
use std::net::IpAddr;
use std::path::Path;
use std::sync::Arc;

use anyhow::{anyhow, Context, Result};
use dashmap::DashMap;
use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose, SanType,
};
use rustls::ServerConfig;
use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};

use crate::config::app_config_dir;

pub struct CertificateAuthority {
    ca_cert: Certificate,
    ca_key: KeyPair,
    ca_cert_pem: String,
    ca_cert_der: CertificateDer<'static>,
    leaf_key: KeyPair,
    leaf_key_der: Vec<u8>,
    cache: DashMap<(String, bool), Arc<ServerConfig>>,
}

impl CertificateAuthority {
    pub fn load_or_create() -> Result<Self> {
        let dir = app_config_dir();
        let cert_path = dir.join("relay-ca.crt");
        let key_path = dir.join("relay-ca.key");

        let (ca_cert, ca_key, ca_cert_pem) = if cert_path.exists() && key_path.exists() {
            match Self::try_load(&cert_path, &key_path) {
                Ok(loaded) => loaded,
                Err(_) => Self::generate_and_save(&cert_path, &key_path)?,
            }
        } else {
            Self::generate_and_save(&cert_path, &key_path)?
        };

        let ca_cert_der = CertificateDer::from(ca_cert.der().to_vec());
        let leaf_key = KeyPair::generate().context("generate leaf keypair")?;
        let leaf_key_der = leaf_key.serialize_der();

        Ok(Self {
            ca_cert,
            ca_key,
            ca_cert_pem,
            ca_cert_der,
            leaf_key,
            leaf_key_der,
            cache: DashMap::new(),
        })
    }

    fn try_load(cert_path: &Path, key_path: &Path) -> Result<(Certificate, KeyPair, String)> {
        let cert_pem = fs::read_to_string(cert_path)?;
        let key_pem = fs::read_to_string(key_path)?;
        let ca_key = KeyPair::from_pem(&key_pem)?;
        let params = CertificateParams::from_ca_cert_pem(&cert_pem)?;
        let ca_cert = params.self_signed(&ca_key)?;
        Ok((ca_cert, ca_key, cert_pem))
    }

    fn generate_and_save(
        cert_path: &Path,
        key_path: &Path,
    ) -> Result<(Certificate, KeyPair, String)> {
        let mut params = CertificateParams::new(Vec::new())?;
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![
            KeyUsagePurpose::KeyCertSign,
            KeyUsagePurpose::CrlSign,
            KeyUsagePurpose::DigitalSignature,
        ];
        params
            .distinguished_name
            .push(DnType::CommonName, "Relay Root CA");
        params
            .distinguished_name
            .push(DnType::OrganizationName, "Relay Security Proxy");

        let now = chrono::Utc::now();
        let year = now.format("%Y").to_string().parse::<i32>().unwrap_or(2026);
        params.not_before = rcgen::date_time_ymd(year - 1, 1, 1);
        params.not_after = rcgen::date_time_ymd(year + 10, 12, 31);

        let ca_key = KeyPair::generate()?;
        let ca_cert = params.self_signed(&ca_key)?;
        let cert_pem = ca_cert.pem();
        let key_pem = ca_key.serialize_pem();

        fs::write(cert_path, &cert_pem)?;
        fs::write(key_path, &key_pem)?;

        Ok((ca_cert, ca_key, cert_pem))
    }

    pub fn ca_cert_pem(&self) -> &str {
        &self.ca_cert_pem
    }

    pub fn export_ca_pem(&self, target_path: &Path) -> Result<()> {
        fs::write(target_path, &self.ca_cert_pem)?;
        Ok(())
    }

    pub fn server_config_for_host(&self, host: &str, http2: bool) -> Result<Arc<ServerConfig>> {
        let clean_host = host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase();
        let key = (clean_host.clone(), http2);
        if let Some(existing) = self.cache.get(&key) {
            return Ok(existing.clone());
        }

        let mut params = CertificateParams::new(Vec::new())?;
        params.distinguished_name.push(DnType::CommonName, &clean_host);
        params.key_usages = vec![
            KeyUsagePurpose::DigitalSignature,
            KeyUsagePurpose::KeyEncipherment,
        ];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];

        if let Ok(ip) = clean_host.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else {
            let dns = rcgen::Ia5String::try_from(clean_host.clone())
                .map_err(|e| anyhow!("invalid DNS name {}: {}", clean_host, e))?;
            params.subject_alt_names.push(SanType::DnsName(dns));
        }

        let now = chrono::Utc::now();
        let year = now.format("%Y").to_string().parse::<i32>().unwrap_or(2026);
        params.not_before = rcgen::date_time_ymd(year - 1, 1, 1);
        params.not_after = rcgen::date_time_ymd(year + 2, 12, 31);

        let leaf_cert = params.signed_by(&self.leaf_key, &self.ca_cert, &self.ca_key)?;
        let leaf_der = CertificateDer::from(leaf_cert.der().to_vec());

        let private_key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.leaf_key_der.clone()));
        #[allow(deprecated)]
        let mut config = ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![leaf_der, self.ca_cert_der.clone()], private_key)?;

        config.alpn_protocols = if http2 {
            vec![b"h2".to_vec(), b"http/1.1".to_vec()]
        } else {
            vec![b"http/1.1".to_vec()]
        };

        let arc = Arc::new(config);
        // Keep cache bounded so memory stays tiny
        if self.cache.len() > 2048 {
            self.cache.clear();
        }
        self.cache.insert(key, arc.clone());
        Ok(arc)
    }
}
