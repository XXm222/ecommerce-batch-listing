import JSZip from 'jszip';

/** 后台某个类目的属性行（名称取后台原样，绝不改写）。 */
export type DouyinAttributeRow = {
  id: string;
  name: string;
  required: boolean;
  group: string;
  hint: string;
};

type AnyRecord = Record<string, unknown>;

const asRecord = (value: unknown): AnyRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : {};

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** 把后台 remark 里的 HTML 压成一行短提示，超长截断。 */
function plain(value: unknown, limit = 80): string {
  const raw = text(value);
  if (!raw) return '';
  const flat = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/**
 * 从后台 getSchema 的 data.model.category_properties.items 生成属性行。
 *
 * 为什么不用固定表：抖店每个叶子类目的属性集合完全不同（轮胎 24 项、手机数据线 19 项、
 * 服饰又一套），写死任何一套都只对一个类目有效。这里只认后台给的 items，顺序、名称、
 * 必填、分组全部照抄。
 */
export function attributeRowsFromSchema(schema: unknown): DouyinAttributeRow[] {
  const root = asRecord(schema);
  const data = asRecord(root.data ?? root);
  const model = asRecord(data.model ?? root.model);
  const props = asRecord(model.category_properties);
  const items = asArray(props.items);

  const rows: DouyinAttributeRow[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    const name = text(item.label);
    if (!name) continue;
    const additions = asRecord(item.additions);
    const group = text(asRecord(additions.prop_group).name) || '其他属性';
    const options = asArray(item.options)
      .map((option) => text(asRecord(option).value_name))
      .filter(Boolean);
    const measures = asArray(additions.measure_templates);
    const uiType = text(additions.ui_type);
    const remark = plain(asRecord(additions.tags).remark);

    let hint = '';
    // 数值+单位的字段也会带一个当前值当 options，所以先判 measure，否则会被误写成「下拉 1 项」。
    if (options.length && !measures.length) {
      const preview = options.slice(0, 4).join('、');
      hint = `下拉 ${options.length} 项：${preview}${options.length > 4 ? '…' : ''}`;
    } else if (measures.length) {
      const units = measures
        .map((one) => {
          const record = asRecord(one);
          const modules = asArray(record.value_modules);
          const fromModules = modules
            .flatMap((module) => asArray(asRecord(module).unit_options))
            .map((unit) => {
              const option = asRecord(unit);
              return text(option.label) || text(option.value_name);
            })
            .filter(Boolean);
          const direct = asArray(record.unit_options)
            .map((unit) => {
              const option = asRecord(unit);
              return text(option.label) || text(option.value_name);
            })
            .filter(Boolean);
          const all = [...fromModules, ...direct];
          return all.length ? all.join('/') : text(record.display_name);
        })
        .filter(Boolean)
        .join('；');
      hint = units ? `数值 + 单位（${units}）` : '数值';
    } else if (uiType === 'select' || uiType === 'cascader') {
      hint = '下拉，选项由后台按品牌/型号联想，需在后台确认';
    } else if (uiType === 'text' || uiType === 'textarea') {
      hint = text(item.placeholder) ? `文本，${text(item.placeholder)}` : '文本';
    } else {
      hint = uiType || '文本';
    }
    if (remark) hint = `${hint}｜${remark}`;

    rows.push({
      id: text(item.id),
      name,
      required: item.required === true,
      group,
      hint,
    });
  }
  return rows;
}

const HEADERS = ['属性名称', '填写值', '后台必填', '填写说明'];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetXml(rows: DouyinAttributeRow[], categoryPath: string): string {
  const body: string[] = [];
  const cell = (ref: string, value: string, style = 0) =>
    `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;

  // 第 1 行：类目（给人看的，不参与解析）
  body.push(
    `<row r="1" ht="24" customHeight="1">${cell('A1', `类目：${categoryPath || '未指定'}（属性名称必须与后台一致，最多 50 项）`, 1)}</row>`,
  );
  body.push(
    `<row r="2" ht="22" customHeight="1">${HEADERS.map((head, index) =>
      cell(`${columnName(index)}2`, head, 2),
    ).join('')}</row>`,
  );
  rows.forEach((row, index) => {
    const line = index + 3;
    body.push(
      `<row r="${line}">${[
        cell(`A${line}`, row.name),
        cell(`B${line}`, ''),
        cell(`C${line}`, row.required ? '是' : '否'),
        cell(`D${line}`, row.hint),
      ].join('')}</row>`,
    );
  });

  const cols = `<cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="2" width="26" customWidth="1"/><col min="3" max="3" width="10" customWidth="1"/><col min="4" max="4" width="66" customWidth="1"/></cols>`;
  const pane = `<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pane}${cols}<sheetData>${body.join('')}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><color rgb="FF1F2A37"/><name val="微软雅黑"/></font><font><b/><sz val="10"/><color rgb="FF5B6675"/><name val="微软雅黑"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF24705F"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD9DEE7"/></left><right style="thin"><color rgb="FFD9DEE7"/></right><top style="thin"><color rgb="FFD9DEE7"/></top><bottom style="thin"><color rgb="FFD9DEE7"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0"/><xf numFmtId="0" fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs>
</styleSheet>`;

/** 生成一份「按类目导出」的属性表（单个工作表，可直接粘进商品资料模板的属性区）。 */
export async function attributeSheetWorkbook(
  rows: DouyinAttributeRow[],
  categoryPath: string,
): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="属性清单" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  zip.file('xl/styles.xml', STYLES);
  zip.file('xl/worksheets/sheet1.xml', sheetXml(rows, categoryPath));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
