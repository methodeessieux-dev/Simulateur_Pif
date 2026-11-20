/**
 * export.js — Export PNG et PDF du Gantt et des résultats
 * Utilise html2canvas (CDN) et jsPDF (CDN)
 */

class ExportManager {
  async exportPNG(elementId, filename = 'gantt-frein.png') {
    const el = document.getElementById(elementId);
    if (!el) { alert('Élément introuvable pour l\'export.'); return; }

    try {
      const canvas = await html2canvas(el, {
        backgroundColor: '#0f172a',
        scale: 2,
        useCORS: true,
        logging: false
      });

      const link = document.createElement('a');
      link.download = filename;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (e) {
      alert('Erreur export PNG : ' + e.message);
    }
  }

  async exportPDF(elementId, filename = 'rapport-frein.pdf', title = 'Simulateur Révision Pièces Frein') {
    const el = document.getElementById(elementId);
    if (!el) { alert('Élément introuvable pour l\'export.'); return; }

    try {
      const canvas = await html2canvas(el, {
        backgroundColor: '#0f172a',
        scale: 1.5,
        useCORS: true,
        logging: false
      });

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();

      // En-tête
      pdf.setFillColor(15, 23, 42);
      pdf.rect(0, 0, pageW, pageH, 'F');
      pdf.setTextColor(245, 158, 11);
      pdf.setFontSize(16);
      pdf.setFont('helvetica', 'bold');
      pdf.text(title, 14, 14);
      pdf.setTextColor(148, 163, 184);
      pdf.setFontSize(9);
      pdf.setFont('helvetica', 'normal');
      pdf.text(`Généré le ${new Date().toLocaleString('fr-FR')}`, 14, 20);

      // Image
      const imgData = canvas.toDataURL('image/png');
      const imgW = pageW - 28;
      const imgH = (canvas.height / canvas.width) * imgW;
      const startY = 26;

      if (imgH <= pageH - startY - 10) {
        pdf.addImage(imgData, 'PNG', 14, startY, imgW, imgH);
      } else {
        // Si trop grand, on scale
        const scale = (pageH - startY - 10) / imgH;
        pdf.addImage(imgData, 'PNG', 14, startY, imgW * scale, imgH * scale);
      }

      pdf.save(filename);
    } catch (e) {
      alert('Erreur export PDF : ' + e.message);
    }
  }

  async exportFullReport(ganttInitId, ganttOptId, statsEl, filename = 'rapport-complet-frein.pdf') {
    try {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();

      const addPage = (canvas, title, pageNum) => {
        if (pageNum > 1) pdf.addPage();
        pdf.setFillColor(15, 23, 42);
        pdf.rect(0, 0, pageW, pageH, 'F');
        pdf.setTextColor(245, 158, 11);
        pdf.setFontSize(13);
        pdf.setFont('helvetica', 'bold');
        pdf.text(`Simulateur Révision Pièces Frein — ${title}`, 14, 12);
        pdf.setTextColor(100, 116, 139);
        pdf.setFontSize(8);
        pdf.text(new Date().toLocaleString('fr-FR'), pageW - 14, 12, { align: 'right' });

        if (canvas) {
          const imgData = canvas.toDataURL('image/png');
          const imgW = pageW - 28;
          const imgH = Math.min((canvas.height / canvas.width) * imgW, pageH - 22);
          pdf.addImage(imgData, 'PNG', 14, 18, imgW, imgH);
        }
      };

      let page = 1;
      const el1 = document.getElementById(ganttInitId);
      if (el1) {
        const c1 = await html2canvas(el1, { backgroundColor: '#0f172a', scale: 1.5 });
        addPage(c1, 'Gantt Initial', page++);
      }

      const el2 = document.getElementById(ganttOptId);
      if (el2) {
        const c2 = await html2canvas(el2, { backgroundColor: '#0f172a', scale: 1.5 });
        addPage(c2, 'Gantt Optimisé', page++);
      }

      pdf.save(filename);
    } catch (e) {
      alert('Erreur export rapport : ' + e.message);
    }
  }
}

window.exportManager = new ExportManager();
