import {crc32} from 'node:zlib';

const documentRelationship='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const spreadsheet='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const packageRelationships='http://schemas.openxmlformats.org/package/2006/relationships';

/** Fixed fixture only, never builds an archive from user files or workbook formulas. */
export function sampleWorkbook(variant:'original'|'different'='original'){
  const fixtureValue=variant==='different'?'第二份固定模拟值':'模拟值';
  const parts={
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="'+packageRelationships+'"><Relationship Id="rId1" Type="'+documentRelationship+'officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':'<workbook xmlns="'+spreadsheet+'" xmlns:r="'+documentRelationship.slice(0,-1)+'"><sheets><sheet name="合成样表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="'+packageRelationships+'"><Relationship Id="rId1" Type="'+documentRelationship+'worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+spreadsheet+'"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>'+fixtureValue+'</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
  };
  const chunks:Buffer[]=[],directory:Buffer[]=[];
  let localOffset=0;
  for(const [path,text] of Object.entries(parts)){
    const name=Buffer.from(path),data=Buffer.from(text),sum=crc32(data);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(sum,14);
    local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
    central.writeUInt32LE(sum,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);
    central.writeUInt16LE(name.length,28);central.writeUInt32LE(localOffset,42);
    directory.push(central,name);chunks.push(local,name,data);localOffset+=local.length+name.length+data.length;
  }
  const end=Buffer.alloc(22),count=directory.length/2;
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);
  end.writeUInt32LE(directory.reduce((n,part)=>n+part.length,0),12);end.writeUInt32LE(localOffset,16);
  return Buffer.concat([...chunks,...directory,end]);
}
