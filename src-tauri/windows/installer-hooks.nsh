; Archive integration cleanup for the NSIS uninstaller.
;
; The keys below mirror the runtime manifest in `archive-core/src/integration.rs`
; and plan §7.5. Keep the three lists in step:
;   - `*`, `Directory` and `Directory\Background` hold the three compress verbs.
;   - The eight archive extensions hold the two extract verbs.
;   - `OpenWithProgids` is a value, so it is removed with DeleteRegValue.

!macro NSIS_HOOK_PREUNINSTALL
  ; File association values (empty REG_SZ values under OpenWithProgids).
  DeleteRegValue HKCU "Software\Classes\.zip\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.7z\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.rar\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.tar\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.gz\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.tgz\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.bz2\OpenWithProgids" "WingHarness.Archive"
  DeleteRegValue HKCU "Software\Classes\.xz\OpenWithProgids" "WingHarness.Archive"

  ; Extract verbs: the eight archive extensions only.
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.zip\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.zip\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.7z\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.7z\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.rar\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.rar\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.tar\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.tar\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.gz\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.gz\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.tgz\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.tgz\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.bz2\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.bz2\shell\WingHarness.EnqueueExtract"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.xz\shell\WingHarness.ExtractHere"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.xz\shell\WingHarness.EnqueueExtract"

  ; Compress verbs: all files, directories and directory backgrounds.
  DeleteRegKey HKCU "Software\Classes\*\shell\WingHarness.CompressZip"
  DeleteRegKey HKCU "Software\Classes\*\shell\WingHarness.Compress7z"
  DeleteRegKey HKCU "Software\Classes\*\shell\WingHarness.EnqueueCompress"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\WingHarness.CompressZip"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\WingHarness.Compress7z"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\WingHarness.EnqueueCompress"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\WingHarness.CompressZip"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\WingHarness.Compress7z"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\WingHarness.EnqueueCompress"

  ; The application registration (SupportedTypes included) and the ProgID.
  DeleteRegKey HKCU "Software\Classes\Applications\wingharness.exe"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive"
!macroend
