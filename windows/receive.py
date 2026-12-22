"""Save one complete export_course_file JSON response from stdin."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile

def receive(info, root, *, exact=False):
    name = info["filename"]
    size, course = info["size"], info["courseId"]
    if not (type(course) is int and course>0 and type(size) is int and 0<size<=32*1024**2
            and re.fullmatch(r'[^<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]+\.(pdf|txt|md|csv|pptx|docx|xlsx|zip)',name,re.I)
            and not re.match(r'(con|prn|aux|nul|com\d|lpt\d)[ .]',name,re.I)):
        raise ValueError("Invalid transfer")
    folder = root if exact else root / str(course)
    folder.mkdir(parents=True,exist_ok=True)
    if not exact and folder.resolve().parent != root.resolve():
        raise ValueError("Invalid directory")
    target = folder / name
    if target.exists():
        raise FileExistsError
    data = base64.b64decode(info["base64"], validate=True)
    if len(data)!=size or hashlib.sha256(data).hexdigest()!=info["sha256"]:
        raise ValueError("Incomplete file")
    if name.lower().endswith(".pdf") and not data.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF")
    temp = tempfile.NamedTemporaryFile(dir=folder,delete=False,suffix=".part")
    try:
        with temp:
            temp.write(data)
        if os.name == "nt":
            os.rename(temp.name,target)
        else:
            os.link(temp.name,target)
        return target
    finally:
        Path(temp.name).unlink(missing_ok=True)

if __name__=="__main__":
    try:
        parser = argparse.ArgumentParser()
        parser.add_argument("--dest", type=Path, help="Save directly into this local folder")
        args = parser.parse_args()
        root = args.dest or Path.cwd()/"MoodleDownloads"
        payload = json.load(sys.stdin.buffer)
        if "files" not in payload:
            print(receive(payload,root,exact=args.dest is not None))
        else:
            failed=len(payload.get("errors",[]))
            for item in payload["files"]:
                try:
                    print(receive(item,root,exact=args.dest is not None))
                except FileExistsError:
                    print("Already exists:",item["filename"])
                except Exception:
                    failed+=1
            print("Next offset:",payload.get("nextOffset"))
            if failed:
                sys.exit(f"{failed} file(s) unavailable or invalid.")
    except FileExistsError:
        sys.exit("File already exists, nothing overwritten.")
    except Exception:
        sys.exit("Transfer failed. Check the file response and destination.")
