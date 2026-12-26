import json
import os

from planner import httputils
from planner.tests import BaseTest

CONTENT_TYPE = httputils.BULK_IMPORT_CONTENT_TYPE
USER = "alice"


def event(uid: str, summary: str = "Event") -> str:
    return (
        "BEGIN:VCALENDAR\r\n"
        "VERSION:2.0\r\n"
        "PRODID:-//Test//EN\r\n"
        "BEGIN:VEVENT\r\n"
        f"UID:{uid}\r\n"
        "DTSTAMP:20260701T000000Z\r\n"
        "DTSTART:20260706T090000Z\r\n"
        "DTEND:20260706T100000Z\r\n"
        f"SUMMARY:{summary}\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )


def card(uid: str, name: str = "Ada") -> str:
    return (
        "BEGIN:VCARD\r\n"
        "VERSION:3.0\r\n"
        f"UID:{uid}\r\n"
        f"FN:{name}\r\n"
        "END:VCARD\r\n"
    )


class TestBulkImport(BaseTest):

    def setup_method(self) -> None:
        super().setup_method()
        rights_path = os.path.join(self.colpath, "rights")
        with open(rights_path, "w") as handle:
            handle.write("[all]\nuser: .*\ncollection: .*\npermissions: RrWw\n")
        self.configure({
            "auth": {"type": "http_x_remote_user", "delay": "0"},
            "rights": {"type": "from_file", "file": rights_path},
            "server": {"delay_on_error": "0"},
        })

    def post_bulk(self, path: str, items, check: int = 200):
        status, headers, body = self.request(
            "POST", path, json.dumps({"items": items}),
            content_type=CONTENT_TYPE, HTTP_X_REMOTE_USER=USER, check=check)
        return status, headers, body

    def test_calendar_bulk_import_and_duplicates(self) -> None:
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        status, headers, body = self.post_bulk(
            "/alice/calendar.ics/", [event("event-1", "One"), event("event-2", "Two")])
        assert status == 200
        assert headers["Content-Type"].startswith("application/json")
        assert json.loads(body) == {"created": 2, "exists": 0, "failed": 0}
        assert "SUMMARY:One" in self.get(
            "/alice/calendar.ics/event-1.ics", HTTP_X_REMOTE_USER=USER)[1]
        assert "SUMMARY:Two" in self.get(
            "/alice/calendar.ics/event-2.ics", HTTP_X_REMOTE_USER=USER)[1]

        status, _, body = self.post_bulk(
            "/alice/calendar.ics/", [event("event-1"), "not an ics"])
        assert status == 200
        assert json.loads(body) == {"created": 0, "exists": 1, "failed": 1}

    def test_calendar_bulk_import_reports_uid_conflict(self) -> None:
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        self.put("/alice/calendar.ics/custom.ics", event("event-1"),
                 HTTP_X_REMOTE_USER=USER)
        status, _, body = self.post_bulk("/alice/calendar.ics/", [event("event-1")])
        assert status == 200
        assert json.loads(body) == {"created": 0, "exists": 0, "failed": 1}
        assert self.get("/alice/calendar.ics/custom.ics",
                        HTTP_X_REMOTE_USER=USER)[0] == 200
        assert self.get("/alice/calendar.ics/event-1.ics",
                        HTTP_X_REMOTE_USER=USER, check=404)[0] == 404

    def test_contacts_bulk_import_and_duplicates(self) -> None:
        self.create_addressbook("/alice/contacts/", HTTP_X_REMOTE_USER=USER)
        status, _, body = self.post_bulk(
            "/alice/contacts/", [card("card-1", "Ada"), card("card-2", "Grace")])
        assert status == 200
        assert json.loads(body) == {"created": 2, "exists": 0, "failed": 0}
        assert "FN:Ada" in self.get(
            "/alice/contacts/card-1.vcf", HTTP_X_REMOTE_USER=USER)[1]
        status, _, body = self.post_bulk("/alice/contacts/", [card("card-1")])
        assert json.loads(body) == {"created": 0, "exists": 1, "failed": 0}

    def test_bulk_import_hashes_unsafe_uid_resource_name(self) -> None:
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        unsafe_uid = "event/with space"
        status, _, body = self.post_bulk("/alice/calendar.ics/", [event(unsafe_uid)])
        assert json.loads(body)["created"] == 1
        assert self.get("/alice/calendar.ics/%s.ics" % (
            __import__("hashlib").sha256(unsafe_uid.encode()).hexdigest()),
            HTTP_X_REMOTE_USER=USER)[0] == 200

    def test_bulk_import_rejects_malformed_request(self) -> None:
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        for data in ("not json", "{}", json.dumps({"items": [1]})):
            status, _, _ = self.request(
                "POST", "/alice/calendar.ics/", data,
                content_type=CONTENT_TYPE, HTTP_X_REMOTE_USER=USER, check=None)
            assert status == 400

    def test_bulk_import_with_owner_only_rights(self) -> None:
        self.configure({"rights": {"type": "owner_only"}})
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        status, _, body = self.post_bulk("/alice/calendar.ics/", [event("event-1")])
        assert status == 200
        assert json.loads(body) == {"created": 1, "exists": 0, "failed": 0}

    def test_bulk_import_requires_collection_and_auth(self) -> None:
        status, _, _ = self.request(
            "POST", "/alice/missing/", json.dumps({"items": [event("event-1")]}),
            content_type=CONTENT_TYPE, HTTP_X_REMOTE_USER=USER, check=None)
        assert status == 404
        self.mkcalendar("/alice/calendar.ics/", HTTP_X_REMOTE_USER=USER)
        status, _, _ = self.request(
            "POST", "/alice/calendar.ics/", json.dumps({"items": [event("event-1")]}),
            content_type=CONTENT_TYPE, check=None)
        assert status == 403
