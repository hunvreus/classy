# Shared by packaging, notarization and signature checks.
case "${CLASSY_PRODUCT:-editor}" in
  editor) product="Classy Editor"; bundle=app.classy.desktop; client=editor ;;
  drive) product="Classy Drive"; bundle=app.classy.drive; client=drive ;;
  *) echo "Expected editor or drive" >&2; exit 2 ;;
esac
