; Archive integration cleanup for the NSIS uninstaller.
;
; The keys below mirror the runtime manifest in `archive-core/src/integration.rs`
; and plan §7.5. Keep the three lists in step:
;   - `*`, `Directory` and `Directory\Background` hold the three compress verbs.
;   - The eight archive extensions hold the two extract verbs.
;   - `OpenWithProgids` is a value, so it is removed with DeleteRegValue.
;   - Each extension's own ProgID is removed as one key tree.
;   - The "associate" action also changed the extensions' default ProgIDs; the
;     backups live under WingHarness.Archive\Associations and are restored here.

!macro RestoreArchiveAssociation EXT PROGID
  ; Only undo an association that is still ours; a later choice is the user's.
  ReadRegStr $1 HKCU "Software\Classes\.${EXT}" ""
  StrCmp $1 "${PROGID}" 0 archive_assoc_done_${EXT}
  ReadRegStr $0 HKCU "Software\Classes\WingHarness.Archive\Associations" "${EXT}"
  StrCmp $0 "" 0 archive_assoc_restore_${EXT}
  DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
  Goto archive_assoc_done_${EXT}
  archive_assoc_restore_${EXT}:
  WriteRegStr HKCU "Software\Classes\.${EXT}" "" "$0"
  archive_assoc_done_${EXT}:

  ; The per-extension icon follows the same rule.
  ReadRegStr $1 HKCU "Software\Classes\.${EXT}\DefaultIcon" ""
  ReadRegStr $2 HKCU "Software\Classes\WingHarness.Archive\Associations" "${EXT}_own"
  StrCmp $1 $2 0 archive_icon_done_${EXT}
  ReadRegStr $0 HKCU "Software\Classes\WingHarness.Archive\Associations" "${EXT}_icon"
  StrCmp $0 "" 0 archive_icon_restore_${EXT}
  DeleteRegValue HKCU "Software\Classes\.${EXT}\DefaultIcon" ""
  Goto archive_icon_done_${EXT}
  archive_icon_restore_${EXT}:
  WriteRegStr HKCU "Software\Classes\.${EXT}\DefaultIcon" "" "$0"
  archive_icon_done_${EXT}:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Windows Error Reporting LocalDumps entry configured at runtime by
  ; `logging::install_crash_dumps`, so crash dumps do not outlive the app.
  DeleteRegKey HKCU "Software\Microsoft\Windows\Windows Error Reporting\LocalDumps\wingharness.exe"
  ; File association values (empty REG_SZ values under OpenWithProgids), one
  ; per format ProgID.
  DeleteRegValue HKCU "Software\Classes\.zip\OpenWithProgids" "WingHarness.Archive.zip"
  DeleteRegValue HKCU "Software\Classes\.7z\OpenWithProgids" "WingHarness.Archive.7z"
  DeleteRegValue HKCU "Software\Classes\.rar\OpenWithProgids" "WingHarness.Archive.rar"
  DeleteRegValue HKCU "Software\Classes\.tar\OpenWithProgids" "WingHarness.Archive.tar"
  DeleteRegValue HKCU "Software\Classes\.gz\OpenWithProgids" "WingHarness.Archive.gz"
  DeleteRegValue HKCU "Software\Classes\.tgz\OpenWithProgids" "WingHarness.Archive.tgz"
  DeleteRegValue HKCU "Software\Classes\.bz2\OpenWithProgids" "WingHarness.Archive.bz2"
  DeleteRegValue HKCU "Software\Classes\.xz\OpenWithProgids" "WingHarness.Archive.xz"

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

  ; Restore the default handler each extension had before "Associate archive
  ; files" replaced it, then remove our keys.
  !insertmacro RestoreArchiveAssociation zip WingHarness.Archive.zip
  !insertmacro RestoreArchiveAssociation 7z WingHarness.Archive.7z
  !insertmacro RestoreArchiveAssociation rar WingHarness.Archive.rar
  !insertmacro RestoreArchiveAssociation tar WingHarness.Archive.tar
  !insertmacro RestoreArchiveAssociation gz WingHarness.Archive.gz
  !insertmacro RestoreArchiveAssociation tgz WingHarness.Archive.tgz
  !insertmacro RestoreArchiveAssociation bz2 WingHarness.Archive.bz2
  !insertmacro RestoreArchiveAssociation xz WingHarness.Archive.xz

  ; The application registration (SupportedTypes included), the fallback ProgID
  ; and the eight format ProgIDs.
  DeleteRegKey HKCU "Software\Classes\Applications\wingharness.exe"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.zip"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.7z"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.rar"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.tar"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.gz"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.tgz"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.bz2"
  DeleteRegKey HKCU "Software\Classes\WingHarness.Archive.xz"
!macroend
