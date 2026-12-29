// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Download a selection as one archive (ABR-735). The format starts where the
 * appliance's own default is (zip when everything is on Windows drives, tar.gz
 * otherwise), and says what each keeps; zip compression is an advanced choice.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Loader2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ArchiveFormat, SelectionSize, ZipCompression } from "@/types/flr";
import type { SelectedItem } from "./FileBrowser";
import { formatBytes } from "./lib";

export function DownloadDialog({
  open,
  onOpenChange,
  items,
  size,
  defaultFormat,
  onDownload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: SelectedItem[];
  size: SelectionSize | null;
  defaultFormat: ArchiveFormat;
  onDownload: (format: ArchiveFormat, compression?: ZipCompression) => Promise<void>;
}) {
  const { t } = useTranslation("restore");
  const [format, setFormat] = useState<ArchiveFormat>(defaultFormat);
  const [compression, setCompression] = useState<ZipCompression>("deflate");
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setFormat(defaultFormat);
      setCompression("deflate");
      setAdvanced(false);
    }
  }, [open, defaultFormat]);

  const submit = async () => {
    setBusy(true);
    try {
      await onDownload(format, format === "zip" ? compression : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("flr.download.title", { count: items.length })}</DialogTitle>
          <DialogDescription>
            {size
              ? t(size.complete ? "flr.selection.size" : "flr.selection.sizeAtLeast", {
                  files: t("flr.selection.files", { count: size.files }),
                  folders: t("flr.selection.folders", { count: size.folders }),
                  bytes: formatBytes(size.bytes),
                })
              : t("flr.download.sizeUnknown")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="flr-format">{t("flr.download.format")}</Label>
            <Select value={format} onValueChange={(v) => setFormat(v === "zip" ? "zip" : "tar.gz")}>
              <SelectTrigger id="flr-format" className="max-w-[200px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tar.gz">tar.gz</SelectItem>
                <SelectItem value="zip">zip</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              {t(format === "tar.gz" ? "flr.download.tarKeeps" : "flr.download.zipKeeps")}
            </p>
          </div>
          {format === "zip" &&
            (advanced ? (
              <div className="space-y-1.5">
                <Label htmlFor="flr-compression">{t("flr.download.compression")}</Label>
                <Select value={compression} onValueChange={(v) => setCompression(v === "store" ? "store" : "deflate")}>
                  <SelectTrigger id="flr-compression" className="max-w-[200px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="deflate">{t("flr.download.deflate")}</SelectItem>
                    <SelectItem value="store">{t("flr.download.store")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setAdvanced(true)}>
                {t("flr.download.advanced")}
              </button>
            ))}
          <p className="text-[11px] text-muted-foreground">{t("flr.download.oneAtATime")}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common:actions.cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || items.length === 0} data-testid="file-download-start">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {t("flr.download.start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
