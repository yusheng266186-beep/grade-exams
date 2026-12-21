'use strict';
// Tiny two-page PDF created locally. The selected second page contains the sample problem.
function samplePdf(){
  const lines=[
    ['Practice sheet - cover'],
    ['18. (10 points) Given f(x) = x^2 - 4x + 3,','(1) Find the vertex of the parabola.','(2) Solve f(x) = 0.']
  ];
  const items=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for(const part of lines){
    items.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 490 165] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(items.length+2)+' 0 R >>');
    const stream='BT /F1 20 Tf 28 125 Td 40 TL '+part.map(s=>'('+s.replace(/[()]/g,'\\$&')+') Tj T*').join(' ')+' ET\n';
    items.push('<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream');
  }
  let pdf='%PDF-1.4\n';
  const offsets=[];
  items.forEach((x,i)=>{offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+x+'\nendobj\n';});
  const end=pdf.length;
  pdf+='xref\n0 '+(items.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size '+(items.length+1)+' /Root 1 0 R >>\nstartxref\n'+end+'\n%%EOF\n';
  return Buffer.from(pdf).toString('base64');
}
module.exports={samplePdf};
