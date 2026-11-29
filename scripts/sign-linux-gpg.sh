#!/usr/bin/env bash
set -euo pipefail

CHECKSUMS_ONLY=false
if [[ "${1:-}" == "--checksums-only" ]]; then
  CHECKSUMS_ONLY=true
  shift
fi

TARGET_DIR="${1:-release}"
if [[ ! -d "${TARGET_DIR}" ]]; then
  echo "Target directory not found: ${TARGET_DIR}" >&2
  exit 1
fi

RAW_KEY="${GPG_PRIVATE_KEY:-${LAUNCHPAD_GPG_KEY:-}}"
PASSPHRASE="${GPG_PASSPHRASE:-${LAUNCHPAD_GPG_PASSPHRASE:-}}"
TEMP_GNUPG=""

cleanup() {
  if [[ -n "${TEMP_GNUPG}" && -d "${TEMP_GNUPG}" ]]; then
    rm -rf "${TEMP_GNUPG}"
  fi
}
trap cleanup EXIT

PASS_ARGS=()
if [[ -n "${PASSPHRASE}" ]]; then
  PASS_ARGS=(--pinentry-mode loopback --passphrase-fd 3)
fi

if [[ -n "${RAW_KEY}" ]]; then
  TEMP_GNUPG="$(umask 077 && mktemp -d)"
  export GNUPGHOME="${TEMP_GNUPG}"
  printf 'allow-loopback-pinentry\n' > "${GNUPGHOME}/gpg-agent.conf"
  printf 'batch\npinentry-mode loopback\n' > "${GNUPGHOME}/gpg.conf"

  KEY_FILE="${GNUPGHOME}/signing.key"
  if printf '%s' "${RAW_KEY}" | grep -q 'BEGIN PGP'; then
    printf '%s\n' "${RAW_KEY}" > "${KEY_FILE}"
  else
    printf '%s' "${RAW_KEY}" | base64 -d > "${KEY_FILE}"
  fi
  chmod 0600 "${KEY_FILE}"

  if [[ -n "${PASSPHRASE}" ]]; then
    gpg --batch "${PASS_ARGS[@]}" --import "${KEY_FILE}" 3<<<"${PASSPHRASE}"
  else
    gpg --batch --import "${KEY_FILE}"
  fi
  rm -f "${KEY_FILE}"
fi

KEY_FPR="${GPG_KEY_FPR:-$(gpg --list-secret-keys --with-colons 2>/dev/null | awk -F: '$1 == "fpr" {print $10; exit}')}"
if [[ -z "${KEY_FPR}" ]]; then
  echo "No GPG secret signing key available. Import a key or set GPG_PRIVATE_KEY." >&2
  exit 1
fi

# Export ASCII-armored public key for users verifying signatures
gpg --batch --yes --armor --export "${KEY_FPR}" > "${TARGET_DIR}/KEYS.asc"

sign_detached() {
  local file="$1"
  if [[ -n "${PASSPHRASE}" ]]; then
    gpg --batch --yes --armor --digest-algo SHA256 --local-user "${KEY_FPR}" \
      "${PASS_ARGS[@]}" --detach-sign --output "${file}.asc" "${file}" 3<<<"${PASSPHRASE}"
  else
    gpg --batch --yes --armor --digest-algo SHA256 --local-user "${KEY_FPR}" \
      --detach-sign --output "${file}.asc" "${file}"
  fi
  gpg --batch --verify "${file}.asc" "${file}"
}

shopt -s nullglob

# Sign RPM payloads natively when rpmsign is available (skipped in --checksums-only mode)
if [[ "${CHECKSUMS_ONLY}" == "false" ]] && command -v rpmsign >/dev/null 2>&1; then
  rpm_files=("${TARGET_DIR}"/*.rpm)
  if (( ${#rpm_files[@]} > 0 )); then
    RPM_MACROS="$(mktemp)"
    cat > "${RPM_MACROS}" <<EOF
%_signature gpg
%_gpg_name ${KEY_FPR}
%_gpg_digest_algo sha256
EOF
    if [[ -n "${GNUPGHOME:-}" ]]; then
      printf '%%_gpg_path %s\n' "${GNUPGHOME}" >> "${RPM_MACROS}"
    fi
    if [[ -n "${PASSPHRASE}" ]]; then
      printf '%%__gpg_sign_cmd %%{__gpg} gpg --batch --no-verbose --no-armor --pinentry-mode loopback --passphrase-fd 3 --digest-algo %%{_gpg_digest_algo} -u "%%{_gpg_name}" -sbo %%{__signature_filename} %%{__plaintext_filename}\n' >> "${RPM_MACROS}"
      for rpm_file in "${rpm_files[@]}"; do
        rpmsign --macros="/usr/lib/rpm/macros:${RPM_MACROS}" --addsign "${rpm_file}" 3<<<"${PASSPHRASE}"
      done
    else
      printf '%%__gpg_sign_cmd %%{__gpg} gpg --batch --no-verbose --no-armor --pinentry-mode loopback --passphrase "" --digest-algo %%{_gpg_digest_algo} -u "%%{_gpg_name}" -sbo %%{__signature_filename} %%{__plaintext_filename}\n' >> "${RPM_MACROS}"
      for rpm_file in "${rpm_files[@]}"; do
        rpmsign --macros="/usr/lib/rpm/macros:${RPM_MACROS}" --addsign "${rpm_file}"
      done
    fi
    rm -f "${RPM_MACROS}"
  fi
fi

# Create detached .asc signatures for Linux packages and checksum manifests
signed_count=0
if [[ "${CHECKSUMS_ONLY}" == "true" ]]; then
  for artifact in "${TARGET_DIR}"/SHA256SUMS.txt; do
    sign_detached "${artifact}"
    signed_count=$((signed_count + 1))
  done
else
  for artifact in "${TARGET_DIR}"/*.AppImage "${TARGET_DIR}"/*.deb "${TARGET_DIR}"/*.rpm "${TARGET_DIR}"/*.snap "${TARGET_DIR}"/SHA256SUMS.txt; do
    sign_detached "${artifact}"
    signed_count=$((signed_count + 1))
  done
fi

if (( signed_count == 0 )); then
  echo "No signable Linux artifacts or SHA256SUMS.txt found in ${TARGET_DIR}" >&2
  exit 1
fi

echo "GPG signed and verified ${signed_count} file(s) with key ${KEY_FPR}."
