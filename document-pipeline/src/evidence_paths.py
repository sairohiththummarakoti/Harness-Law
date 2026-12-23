"""Portal evidence layout in the harnesslaw-prod-evidence bucket.

Uploads (written by the portal, lib/evidence-storage.ts):
    users/<user_id>/<case>/files/<folder_id>/upload-<hash>-<original name>.<ext>
      user_id   = sha256(portal user ID), hex
      case      = the evidence folder's name, slugged (e.g. "Evidence", "Awards")
      folder_id = sha256([case ID, folder ID]); SHARED by every file in that folder
      hash      = sha256([user, case, upload ID]); unique per upload -> our file_id
Derived files (written by evidence-worker, next to the upload, one folder per upload):
    users/<user_id>/<case>/files/<folder_id>/derived/upload-<hash>/document.txt
    users/<user_id>/<case>/files/<folder_id>/derived/upload-<hash>/docling.json
    users/<user_id>/<case>/files/<folder_id>/derived/upload-<hash>/chunks.jsonl
"""
import re

UPLOAD_KEY = re.compile(
    r"^users/(?P<user_id>[^/]+)/(?P<case>[^/]+)/files/(?P<folder_id>[^/]+)/"
    r"(?P<upload>(?P<upload_id>upload-(?P<file_id>[0-9a-f]+))-(?P<file_name>[^/]+))$"
)

# Formats Docling reads natively (docling 2.154 InputFormat), grouped for clarity.
SUPPORTED_EXTENSIONS = {
    "pdf",
    "docx", "dotx", "docm", "odt", "rtf",
    "pptx", "ppsx", "odp",
    "xlsx", "xlsm", "ods", "csv",
    "jpg", "jpeg", "png", "tif", "tiff", "bmp", "webp",
    "eml", "msg",
    "html", "htm", "md", "txt",
}


def parse_upload_key(key):
    """Dict with user_id, case, folder_id, file_id, file_name, extension; None if not a portal upload."""
    m = UPLOAD_KEY.match(key)
    if not m:
        return None
    info = m.groupdict()
    info["extension"] = info["file_name"].rsplit(".", 1)[-1].lower() if "." in info["file_name"] else ""
    info["folder"] = key[: -len(info["upload"])]  # users/<u>/<case>/files/<file>/
    return info


# First bytes of the file -> extension, for uploads whose name lost its extension
# (the portal caps the S3 key at ~308 characters, so long file names are cut, ".pdf" included).
MAGIC = [(b"%PDF", "pdf"), (b"\x89PNG", "png"), (b"\xff\xd8\xff", "jpg"),
         (b"II*\x00", "tiff"), (b"MM\x00*", "tiff")]


def sniff_extension(head):
    """Extension for these first bytes, or None (Office files are zips: not guessed)."""
    for magic, ext in MAGIC:
        if head.startswith(magic):
            return ext
    return None


def is_supported(info):
    return info is not None and info["extension"] in SUPPORTED_EXTENSIONS


DERIVED_ROOT = "derived/"   # outside users/: the S3 -> SQS notification on users/ does not fire for our outputs


def derived_key(info, name):
    return f"{DERIVED_ROOT}{info['folder']}{info['upload_id']}/{name}"


def legacy_derived_key(info, name):
    """Where derived files were written before they moved out of users/."""
    return f"{info['folder']}derived/{info['upload_id']}/{name}"
